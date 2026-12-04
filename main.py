"""
Carbon LCA Backend
==================
FastAPI + SQLite backend for a process-based carbon footprint / LCA calculator.

Run the API with:
    pip install -r requirements.txt
    uvicorn main:app --reload --host 127.0.0.1 --port 8000
For development, run the React/Vite frontend separately from frontend/.
For production, build frontend/ and this app serves frontend/dist/index.html.

Data model
----------
EmissionFactor : the backend "dataset" (inventory master data: name, unit, factor)
Project        : a top-level LCA study
Process        : one step in the process chain, belongs to a Project
Flow           : one input or output line item on a Process. May reference an
                 EmissionFactor (to auto-pull a factor) and/or a source Flow
                 from an earlier Process (to chain an output into an input).

How emissions travel along the chain
------------------------------------
* A normal input adds   amount x emission factor   to its process. Its unit
  must be the unit the factor is priced in (a factor "per L" never meets "kg").
* A chained input takes some (or all) of an earlier process's output and brings
  that part's embodied emissions along:  amount x (kg CO2-eq per unit of output).
    - give it an amount and it is FIXED (at most what is still left of the output);
    - give none and it is AUTO: it takes whatever the fixed takers leave, shared
      equally between auto takers, and follows later changes upstream.
  Several inputs can therefore share one output without any emission being
  counted twice.
* process_emission = direct_emission   (added by the process itself)
                   + carried_emission  (arrived through chained inputs).
* Included product outputs carry their MASS SHARE of the process_emission:

        emission(output) = (output amount / included OUTPUT mass) x process_emission

  Included shares sum to 1. Product outputs excluded from allocation carry no
  emissions, but remain available for downstream material flows.
  An output's amount is either typed in, or "auto": the input mass that the
  other outputs do not account for (all of it if it is the only output; shared
  equally between several auto outputs). An auto output is therefore always a
  real product mass and can never swallow the split.
  The output's  kg CO2-eq per unit  is the emission it carries / its amount.
  For outputs that were auto-created in the inventory this figure is written to
  the inventory item (an item belongs to the project that makes it).
* The project total only adds up each process's DIRECT emission, so emissions
  that are carried forward are never counted twice.
* One output per project can be the reference product (setting it moves the flag).

Safety
------
* Only the origins in ALLOWED_ORIGINS (plus the page's own origin) may call the
  API from a browser; no credentials; state-changing requests from any other
  origin are refused; the Host header is checked (DNS-rebinding); responses carry
  anti-framing headers. Settings via environment variables:
      LCA_ALLOWED_ORIGINS="http://localhost:5500,..."   LCA_ALLOWED_HOSTS="localhost,127.0.0.1"
      LCA_ALLOW_NULL_ORIGIN=1   (only if you open index.html straight from disk)
* Numbers are bounded and must be finite; names are trimmed, non-empty and capped.
* Keep uvicorn on 127.0.0.1 (the default). Accounts use HTTP-only signed
  sessions and persisted scrypt password hashes; configure the initial admin
  and worker passwords in the private .env file.
"""

from __future__ import annotations

import datetime as dt
import base64
import hashlib
import hmac
import json
import os
import re
from dataclasses import dataclass, field as dc_field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import (
    Boolean, Column, DateTime, Float, ForeignKey, Integer, String,
    create_engine, func,
)
from sqlalchemy.orm import (
    Session, declarative_base, joinedload, relationship, selectinload, sessionmaker,
)

load_dotenv(Path(__file__).with_name(".env"), override=False)

# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------

DATABASE_URL = os.environ.get("LCA_DATABASE_URL", "sqlite:///./lca.db")
FRONTEND_DIST = Path(__file__).with_name("frontend") / "dist"
FRONTEND_INDEX = FRONTEND_DIST / "index.html"

MAX_NAME = 200          # characters
MAX_UNIT = 30
MAX_AMOUNT = 1e12       # |amount| limit
MAX_FACTOR = 1e9        # |emission factor| limit
DATA_VERSION = 3        # stored in SQLite "PRAGMA user_version"
SESSION_COOKIE = "carbon_lca_session"
SESSION_MAX_AGE = 12 * 60 * 60


def _env_list(name: str, default: str) -> List[str]:
    return [x.strip() for x in os.environ.get(name, default).split(",") if x.strip()]


_DEV_PORTS = (8000, 8080, 3000, 5173) + tuple(range(5500, 5511))   # this app, VS Code Live Server (5500, and 5501+ when 5500 is busy), common dev servers
ALLOWED_ORIGINS = _env_list(
    "LCA_ALLOWED_ORIGINS",
    ",".join(f"http://{h}:{p}" for p in _DEV_PORTS for h in ("localhost", "127.0.0.1")),
)
if os.environ.get("LCA_ALLOW_NULL_ORIGIN") == "1":
    ALLOWED_ORIGINS.append("null")              # pages opened from file:// send "Origin: null"
ALLOWED_HOSTS = _env_list("LCA_ALLOWED_HOSTS", "localhost,127.0.0.1")

# ---------------------------------------------------------------------------
# Database setup
# ---------------------------------------------------------------------------

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
Base = declarative_base()

# Inventory items created automatically from a process OUTPUT carry this
# category. Their factor is not typed in: it is calculated from the process
# that makes them (see evaluate_project / sync_project).
AUTO_CATEGORY = "process output"
AUTO_SOURCE = "auto-calculated from the process that produces it"
KEPT_SOURCE = "kept from a deleted process — edit the factor if needed"
PLACEHOLDER_SOURCE = "auto-added from process flow — set a real factor in the Inventory panel"


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


# ---------------------------------------------------------------------------
# ORM models
# ---------------------------------------------------------------------------

class EmissionFactor(Base):
    """The backend emission-factor 'dataset'. Replace/extend with your own data."""
    __tablename__ = "emission_factors"

    id = Column(Integer, primary_key=True)
    name = Column(String, unique=True, nullable=False)
    unit = Column(String, nullable=False)              # e.g. kg, kWh, MJ, m3
    factor = Column(Float, nullable=False)              # numeric value
    factor_unit = Column(String, nullable=False)        # always "kg CO2-eq/<unit>"
    category = Column(String, default="general")
    source = Column(String, default="example dataset")  # citation / dataset name


class Project(Base):
    __tablename__ = "projects"

    id = Column(Integer, primary_key=True)
    name = Column(String, nullable=False)
    description = Column(String, default="")
    created_at = Column(DateTime, default=_utcnow)
    # The user who owns this study. Each user only ever sees their own studies.
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)

    processes = relationship(
        "Process", back_populates="project",
        cascade="all, delete-orphan", order_by="Process.order_index"
    )


class Process(Base):
    __tablename__ = "processes"

    id = Column(Integer, primary_key=True)
    project_id = Column(Integer, ForeignKey("projects.id"), nullable=False)
    name = Column(String, nullable=False)
    order_index = Column(Integer, default=0)

    project = relationship("Project", back_populates="processes")
    flows = relationship(
        "Flow", back_populates="process",
        cascade="all, delete-orphan", foreign_keys="Flow.process_id"
    )


class Flow(Base):
    """A single input or output line on a process."""
    __tablename__ = "flows"

    id = Column(Integer, primary_key=True)
    process_id = Column(Integer, ForeignKey("processes.id"), nullable=False)
    direction = Column(String, nullable=False)  # "input" | "output"
    name = Column(String, nullable=False)
    amount = Column(Float, nullable=False)
    unit = Column(String, nullable=False)

    inventory_id = Column(Integer, ForeignKey("emission_factors.id"), nullable=True)
    # For a chained input: the earlier process's output it takes from.
    source_flow_id = Column(Integer, ForeignKey("flows.id"), nullable=True)

    # Whether this flow should be "burdened" (contribute amount * factor to the
    # process's emissions). Inputs default True; outputs default False (an
    # output is a product carrying the process's emissions, not a new emission,
    # unless it's e.g. a waste stream being treated/incinerated).
    is_burdened = Column(Boolean, default=True)
    # Marks the reference/functional product (at most one per project).
    is_reference_product = Column(Boolean, default=False)
    # Product outputs included in the mass-allocation denominator.
    include_in_mass_allocation = Column(Boolean, nullable=False, default=True, server_default="1")
    # "Auto" amount (the column keeps its old name so existing databases still open):
    #   output         -> the input mass the other outputs do not account for;
    #   chained input  -> whatever the other (fixed) takers leave of its source output.
    # False means the amount was typed in and is kept as entered.
    is_auto_output = Column(Boolean, default=False)

    process = relationship("Process", back_populates="flows", foreign_keys=[process_id])
    inventory = relationship("EmissionFactor")


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    username = Column(String(50), unique=True, nullable=False, index=True)
    role = Column(String(10), nullable=False)
    password_hash = Column(String(200), nullable=False)
    auth_version = Column(Integer, nullable=False, default=1)


Base.metadata.create_all(engine)


def _hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${base64.urlsafe_b64encode(salt).decode('ascii')}${base64.urlsafe_b64encode(digest).decode('ascii')}"


def _verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, salt_text, digest_text = encoded.split("$", 2)
        if algorithm != "scrypt":
            return False
        salt = base64.urlsafe_b64decode(salt_text.encode("ascii"))
        expected = base64.urlsafe_b64decode(digest_text.encode("ascii"))
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=len(expected))
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError, UnicodeEncodeError):
        return False


def seed_auth_accounts():
    db = SessionLocal()
    try:
        for username, role, env_name in (
            ("admin", "admin", "LCA_ADMIN_PASSWORD"),
            ("worker", "worker", "LCA_WORKER_PASSWORD"),
        ):
            password = os.environ.get(env_name, "")
            if password and not db.query(User).filter(User.username == username).first():
                db.add(User(username=username, role=role, password_hash=_hash_password(password)))
        db.commit()
    finally:
        db.close()


seed_auth_accounts()

# ---------------------------------------------------------------------------
# Seed example emission-factor dataset (REPLACE with your real dataset)
# ---------------------------------------------------------------------------

DEFAULT_FACTORS = [
    # name, unit, factor, factor_unit, category
    ("Electricity (grid mix)", "kWh", 0.42, "kg CO2-eq/kWh", "energy"),
    ("Natural Gas", "kg", 2.75, "kg CO2-eq/kg", "energy"),
    ("Hydrogen (grey, SMR)", "kg", 10.20, "kg CO2-eq/kg", "feedstock"),
    ("Hydrogen (green, electrolysis)", "kg", 1.00, "kg CO2-eq/kg", "feedstock"),
    ("CO2 (captured feedstock)", "kg", 0.00, "kg CO2-eq/kg", "feedstock"),
    ("Methanol (market)", "kg", 0.55, "kg CO2-eq/kg", "chemical"),
    ("Water (process, treated)", "kg", 0.0003, "kg CO2-eq/kg", "utility"),
    ("Steam (industrial)", "kg", 0.20, "kg CO2-eq/kg", "utility"),
    ("Diesel", "L", 2.68, "kg CO2-eq/L", "fuel"),
    ("Steel (primary)", "kg", 2.30, "kg CO2-eq/kg", "material"),
]


def seed_factors():
    db = SessionLocal()
    try:
        if db.query(EmissionFactor).count() == 0:
            for name, unit, factor, factor_unit, category in DEFAULT_FACTORS:
                db.add(EmissionFactor(
                    name=name, unit=unit, factor=factor,
                    factor_unit=factor_unit, category=category,
                    source="placeholder example — replace with your dataset"
                ))
            db.commit()
    finally:
        db.close()


seed_factors()

# ---------------------------------------------------------------------------
# Pydantic schemas
# ---------------------------------------------------------------------------

def _amount(default=...):
    return Field(default, allow_inf_nan=False, ge=-MAX_AMOUNT, le=MAX_AMOUNT)


def _factor(default=...):
    return Field(default, allow_inf_nan=False, ge=-MAX_FACTOR, le=MAX_FACTOR)


class EmissionFactorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    unit: str
    factor: float
    factor_unit: str
    category: str
    source: str


class EmissionFactorIn(BaseModel):
    name: str = Field(max_length=MAX_NAME)
    unit: str = Field(max_length=MAX_UNIT)
    factor: float = _factor()
    factor_unit: str = Field(default="", max_length=100)   # ignored: always "kg CO2-eq/<unit>"
    category: str = Field(default="custom", max_length=50)
    source: str = Field(default="user-added", max_length=200)


class ProjectIn(BaseModel):
    name: str = Field(max_length=MAX_NAME)
    description: str = Field(default="", max_length=2000)


class ProjectOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str
    created_at: dt.datetime


class ProcessIn(BaseModel):
    name: str = Field(max_length=MAX_NAME)


class ProcessRename(BaseModel):
    name: str = Field(max_length=MAX_NAME)


class FlowIn(BaseModel):
    """
    Adding a flow goes through ONE of three routes (exactly one must be given):
      - inventory_id: an existing inventory item (its unit is the flow's unit);
      - new_inventory_name: a name not in the inventory yet, so a new item is
        created. For an input give new_inventory_factor too (kg CO2-eq per `unit`);
      - source_flow_id: chain an input from an earlier process's output.
        `amount` = how much to take (fixed); leave it out to take what is left (auto).

    `amount` is required for inputs. For outputs it is the amount produced;
    leave it out and the output is "auto" (the input mass the other outputs do
    not account for). `unit` is the unit of an output / of a NEW input item;
    for an input from the inventory it must match the item's unit.
    Product outputs are included in mass allocation by default; excluded
    outputs remain available for chaining but carry no allocated emissions.
    """
    direction: str = Field(pattern="^(input|output)$")
    inventory_id: Optional[int] = None
    new_inventory_name: Optional[str] = Field(default=None, max_length=MAX_NAME)
    new_inventory_factor: Optional[float] = _factor(None)
    amount: Optional[float] = _amount(None)
    unit: Optional[str] = Field(default=None, max_length=MAX_UNIT)
    source_flow_id: Optional[int] = None
    is_reference_product: bool = False
    include_in_mass_allocation: bool = True


class FlowUpdate(BaseModel):
    name: Optional[str] = Field(default=None, max_length=MAX_NAME)
    amount: Optional[float] = _amount(None)
    unit: Optional[str] = Field(default=None, max_length=MAX_UNIT)
    inventory_id: Optional[int] = None
    is_burdened: Optional[bool] = None
    is_reference_product: Optional[bool] = None
    is_auto_output: Optional[bool] = None
    include_in_mass_allocation: Optional[bool] = None


class FlowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    process_id: int
    direction: str
    name: str
    amount: float
    unit: str
    inventory_id: Optional[int]
    source_flow_id: Optional[int]
    is_burdened: bool
    is_reference_product: bool
    include_in_mass_allocation: bool = True
    # True = the amount is derived (see Flow.is_auto_output); False = typed in.
    is_auto_output: bool = False
    # True for an input that is chained from an earlier process's output.
    is_carried: bool = False
    # How many chained inputs in later processes take from this (output) flow.
    used_by: int = 0
    # Outputs only: how much those inputs take in total / what is not claimed by
    # fixed-amount inputs (= what a new input can still take) / claims exceed the output.
    consumed: float = 0.0
    remaining: float = 0.0
    over_consumed: bool = False
    # kg CO2-eq per unit. Inputs: the inventory factor (or, for a chained
    # input, the factor of the output it comes from). Outputs: calculated.
    factor: Optional[float] = None
    factor_unit: Optional[str] = None
    # Inputs: emission added / carried into the process.
    # Outputs: the part of the process emission this output carries
    #          = share x process_emission.
    emission: float = 0.0
    # Product outputs only: output amount / included output mass (see module docstring).
    share: Optional[float] = None


class ProcessOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    project_id: int
    name: str
    order_index: int
    flows: List[FlowOut]
    # Cumulative: direct_emission + carried_emission. This is what the
    # process's outputs carry forward.
    process_emission: float = 0.0
    direct_emission: float = 0.0    # emitted by this process itself
    carried_emission: float = 0.0   # arrived from earlier processes
    allocation_base: float = 0.0    # sum of included product-output amounts


class ProjectDetailOut(BaseModel):
    id: int
    name: str
    description: str
    created_at: dt.datetime
    processes: List[ProcessOut]
    total_emission: float
    reference_amount: Optional[float] = None
    reference_unit: Optional[str] = None
    emission_per_reference_unit: Optional[float] = None
    process_contribution_pct: dict


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def clean_name(value: Optional[str], what: str = "Name") -> str:
    name = (value or "").strip()
    if not name:
        raise HTTPException(400, f"{what} cannot be empty.")
    if len(name) > MAX_NAME:
        raise HTTPException(400, f"{what} is too long (max {MAX_NAME} characters).")
    return name


def clean_unit(value: Optional[str]) -> str:
    unit = (value or "").strip()
    if not unit:
        raise HTTPException(400, "Unit cannot be empty.")
    if len(unit) > MAX_UNIT:
        raise HTTPException(400, f"Unit is too long (max {MAX_UNIT} characters).")
    return unit


def norm_unit(unit: Optional[str]) -> str:
    return (unit or "").strip().lower()


def factor_unit_for(unit: str) -> str:
    """Every emission is kg CO2-eq, so a factor is always 'kg CO2-eq per <unit>'."""
    return f"kg CO2-eq/{unit}"


def like_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _tol(x: float) -> float:
    return 1e-9 * max(1.0, abs(x))


def find_item(db: Session, name: str, exclude_id: Optional[int] = None) -> Optional[EmissionFactor]:
    """Inventory lookup by name, ignoring case ('diesel' is 'Diesel')."""
    q = db.query(EmissionFactor).filter(func.lower(EmissionFactor.name) == func.lower(name))
    if exclude_id is not None:
        q = q.filter(EmissionFactor.id != exclude_id)
    return q.order_by(EmissionFactor.id).first()


def has_output_elsewhere(db: Session, inv_id: int, project_id: int) -> bool:
    """Is this inventory item the product of a process in ANOTHER project?"""
    return db.query(Flow.id).join(Process, Flow.process_id == Process.id).filter(
        Flow.inventory_id == inv_id, Flow.direction == "output", Process.project_id != project_id,
    ).first() is not None


def owned_project(db: Session, request: Request, project_id: int) -> Project:
    """The project, only if the signed-in user owns it. Someone else's study
    looks exactly like a study that does not exist (404)."""
    proj = db.get(Project, project_id)
    if not proj or proj.owner_id != request.state.user_id:
        raise HTTPException(404, "Project not found")
    return proj


def owned_process(db: Session, request: Request, process_id: int) -> Process:
    proc = db.get(Process, process_id)
    if not proc or not proc.project or proc.project.owner_id != request.state.user_id:
        raise HTTPException(404, "Process not found")
    return proc


def owned_flow(db: Session, request: Request, flow_id: int) -> Flow:
    flow = db.get(Flow, flow_id)
    if not flow or not flow.process or not flow.process.project \
            or flow.process.project.owner_id != request.state.user_id:
        raise HTTPException(404, "Flow not found")
    return flow


# ---------------------------------------------------------------------------
# Calculation engine
# ---------------------------------------------------------------------------

@dataclass
class FlowCalc:
    amount: float
    emission: float = 0.0
    factor: Optional[float] = None
    factor_unit: Optional[str] = None
    carried: bool = False
    share: Optional[float] = None        # product outputs: fraction of the process emission carried
    consumed: float = 0.0                # outputs: amount taken by chained inputs
    fixed_taken: float = 0.0             # outputs: amount claimed by fixed-amount inputs
    over_consumed: bool = False


@dataclass
class ProcessCalc:
    direct: float = 0.0
    carried: float = 0.0
    alloc_base: float = 0.0              # sum of included product-output amounts

    @property
    def total(self) -> float:
        return self.direct + self.carried


@dataclass
class ProjectCalc:
    flows: Dict[int, FlowCalc] = dc_field(default_factory=dict)
    processes: Dict[int, ProcessCalc] = dc_field(default_factory=dict)
    used_by: Dict[int, int] = dc_field(default_factory=dict)
    # inventory_id -> (factor, unit) for auto-created output items
    auto_items: Dict[int, Tuple[float, str]] = dc_field(default_factory=dict)
    total: float = 0.0


def evaluate_project(project: Project) -> ProjectCalc:
    """Pure calculation: walks the processes in order and works out every
    flow's amount / emission and every process's direct + carried emission.
    Nothing is written to the database here."""
    calc = ProjectCalc()
    procs = list(project.processes)
    produced: Dict[int, FlowCalc] = {}   # product outputs of the processes handled so far
    derived: Dict[int, float] = {}       # inventory_id -> factor derived from the process making it

    # Who takes what from each output (inputs chained from an EARLIER process):
    # source id -> [total of the fixed amounts, number of auto takers]
    out_index: Dict[int, int] = {}
    for i, proc in enumerate(procs):
        for o in proc.flows:
            if o.direction == "output" and not o.is_burdened:
                out_index[o.id] = i
    groups: Dict[int, List[float]] = {}
    for i, proc in enumerate(procs):
        for f in proc.flows:
            if f.direction == "input" and f.source_flow_id in out_index and out_index[f.source_flow_id] < i:
                g = groups.setdefault(f.source_flow_id, [0.0, 0.0])
                if f.is_auto_output:
                    g[1] += 1
                else:
                    g[0] += f.amount

    for proc in procs:
        pc = ProcessCalc()
        input_amount = 0.0

        # ---- inputs ---------------------------------------------------------
        for f in (x for x in proc.flows if x.direction == "input"):
            fc = FlowCalc(amount=f.amount)
            src = produced.get(f.source_flow_id) if f.source_flow_id else None
            if src is not None and f.source_flow_id in groups:
                # Chained: takes its part of the earlier output and carries that part's emissions.
                fixed, n_auto = groups[f.source_flow_id]
                fc.carried = True
                if f.is_auto_output:                      # whatever the fixed takers leave, shared by the autos
                    fc.amount = max(0.0, src.amount - fixed) / n_auto
                elif fixed > src.amount:                  # claims exceed the output: scale them down
                    fc.amount = f.amount * (src.amount / fixed)
                else:
                    fc.amount = f.amount
                src.consumed += fc.amount
                fc.factor, fc.factor_unit = src.factor, src.factor_unit
                calc.used_by[f.source_flow_id] = calc.used_by.get(f.source_flow_id, 0) + 1
            elif f.inventory is not None:
                fc.factor = derived.get(f.inventory.id, f.inventory.factor)
                fc.factor_unit = f.inventory.factor_unit
            if f.is_burdened and fc.factor is not None:
                fc.emission = fc.amount * fc.factor
            if fc.carried:
                pc.carried += fc.emission
            else:
                pc.direct += fc.emission
            input_amount += fc.amount
            calc.flows[f.id] = fc

        # ---- outputs --------------------------------------------------------
        outputs = [x for x in proc.flows if x.direction == "output"]
        # An "auto" output is the input mass that the typed outputs do not account
        # for (all of it when there are none); several autos share that rest equally.
        typed_sum = sum(x.amount for x in outputs if not x.is_auto_output)
        autos = [x for x in outputs if x.is_auto_output and not x.is_burdened]
        auto_each = max(0.0, input_amount - typed_sum) / len(autos) if autos else 0.0
        products: List[Tuple[Flow, FlowCalc]] = []
        for o in outputs:
            if o.is_auto_output:
                amount = input_amount if o.is_burdened else auto_each
            else:
                amount = o.amount
            fc = FlowCalc(amount=amount)
            calc.flows[o.id] = fc
            if o.is_burdened:
                # Waste-type output (set through the API): treated at its
                # inventory factor, which adds to this process's own emission.
                if o.inventory is not None:
                    fc.factor = derived.get(o.inventory.id, o.inventory.factor)
                    fc.factor_unit = o.inventory.factor_unit
                    fc.emission = fc.amount * fc.factor
                    pc.direct += fc.emission
            else:
                products.append((o, fc))

        # Included product outputs divide the full process emission by mass.
        pc.alloc_base = sum(
            fc.amount for o, fc in products if o.include_in_mass_allocation
        )
        for o, fc in products:
            included = o.include_in_mass_allocation and pc.alloc_base > 0
            fc.share = fc.amount / pc.alloc_base if included else 0.0
            fc.emission = pc.total * fc.share
            fc.factor = fc.emission / fc.amount if fc.amount > 0 else None
            fc.factor_unit = f"kg CO2-eq/{o.unit}"
            fc.fixed_taken = groups.get(o.id, [0.0, 0.0])[0]
            fc.over_consumed = fc.fixed_taken > fc.amount + _tol(fc.amount) 
            produced[o.id] = fc
            inv = o.inventory
            if inv is not None and inv.category == AUTO_CATEGORY and fc.factor is not None:
                derived[inv.id] = fc.factor
                calc.auto_items[inv.id] = (fc.factor, o.unit)

        calc.processes[proc.id] = pc
        calc.total += pc.direct

    return calc


# ---------------------------------------------------------------------------
# Persistence helpers (load, recalculate, tidy, migrate)
# ---------------------------------------------------------------------------

def load_project(db: Session, project_id: int) -> Optional[Project]:
    """The project with its processes, flows and inventory links in a handful of queries."""
    return db.get(
        Project, project_id, populate_existing=True,
        options=[selectinload(Project.processes).selectinload(Process.flows).joinedload(Flow.inventory)],
    )


def sync_project(db: Session, project_id: int) -> Optional[ProjectCalc]:
    """Recalculate a project and persist the derived values: amounts of auto
    flows, the single reference product, and the factor of the auto-created
    inventory items this project produces. Call after anything that can change
    the numbers."""
    project = load_project(db, project_id)
    if project is None:
        return None
    calc = evaluate_project(project)
    # One reference product per project (older data could hold several): keep the last.
    flagged = [f for p in project.processes for f in p.flows
               if f.direction == "output" and f.is_reference_product]
    for f in flagged[:-1]:
        f.is_reference_product = False
    for p in project.processes:
        for f in p.flows:
            if f.direction != "output" and f.is_reference_product:
                f.is_reference_product = False
    for proc in project.processes:
        for f in proc.flows:
            if f.is_auto_output:                       # typed amounts are never overwritten
                f.amount = calc.flows[f.id].amount
    for inv_id, (factor, unit) in calc.auto_items.items():
        inv = db.get(EmissionFactor, inv_id)
        if inv is None or inv.category != AUTO_CATEGORY:
            continue
        if has_output_elsewhere(db, inv_id, project_id):
            continue                                   # shared by another project: leave it alone
        inv.factor = factor
        inv.unit = unit
        inv.factor_unit = factor_unit_for(unit)
        inv.source = AUTO_SOURCE
    db.commit()
    return calc


def tidy_auto_items(db: Session) -> None:
    """An auto item lives only while a process produces it: when none does, it is
    deleted if nothing uses it, or turned into a normal (editable) item if
    something still does."""
    changed = False
    for inv in db.query(EmissionFactor).filter(EmissionFactor.category == AUTO_CATEGORY).all():
        if db.query(Flow.id).filter(Flow.inventory_id == inv.id, Flow.direction == "output").first():
            continue
        if db.query(Flow.id).filter(Flow.inventory_id == inv.id).first():
            inv.category, inv.source = "custom", KEPT_SOURCE
        else:
            db.delete(inv)
        changed = True
    if changed:
        db.commit()


def migrate_legacy_data() -> None:
    """One-time upgrade of databases written by older versions."""
    with engine.begin() as conn:
        # Studies now belong to a user. Add the column to older databases and
        # hand every study that has no owner yet to the administrator.
        cols = [row[1] for row in conn.exec_driver_sql("PRAGMA table_info(projects)").fetchall()]
        if "owner_id" not in cols:
            conn.exec_driver_sql("ALTER TABLE projects ADD COLUMN owner_id INTEGER REFERENCES users(id)")
        flow_cols = [row[1] for row in conn.exec_driver_sql("PRAGMA table_info(flows)").fetchall()]
        if "include_in_mass_allocation" not in flow_cols:
            conn.exec_driver_sql(
                "ALTER TABLE flows ADD COLUMN include_in_mass_allocation BOOLEAN NOT NULL DEFAULT 1"
            )
        admin_id = conn.exec_driver_sql("SELECT id FROM users WHERE username = 'admin'").scalar()
        if admin_id is not None:
            conn.exec_driver_sql("UPDATE projects SET owner_id = ? WHERE owner_id IS NULL", (admin_id,))
        version = conn.exec_driver_sql("PRAGMA user_version").scalar() or 0
        if version < DATA_VERSION:
            # Chained inputs used to follow their source output; that is now the "auto" amount.
            conn.exec_driver_sql(
                "UPDATE flows SET is_auto_output = 1 WHERE direction = 'input' AND source_flow_id IS NOT NULL"
            )
            conn.exec_driver_sql(f"PRAGMA user_version = {DATA_VERSION}")


def resync_all_projects() -> None:
    """Run at start-up so projects saved by an older version pick up the current
    calculation without any manual step."""
    db = SessionLocal()
    try:
        for (pid,) in db.query(Project.id).all():
            try:
                sync_project(db, pid)
            except Exception as exc:  # never block start-up on one odd project
                db.rollback()
                print(f"[startup] could not recalculate project {pid}: {exc}")
        tidy_auto_items(db)
    finally:
        db.close()


def flow_to_out(flow: Flow, calc: ProjectCalc) -> FlowOut:
    fc = calc.flows.get(flow.id) or FlowCalc(amount=flow.amount)
    is_output = flow.direction == "output"
    return FlowOut(
        id=flow.id, process_id=flow.process_id, direction=flow.direction,
        name=flow.name, amount=fc.amount, unit=flow.unit,
        inventory_id=flow.inventory_id, source_flow_id=flow.source_flow_id,
        is_burdened=flow.is_burdened, is_reference_product=flow.is_reference_product,
        include_in_mass_allocation=flow.include_in_mass_allocation,
        is_auto_output=flow.is_auto_output,
        is_carried=fc.carried, used_by=calc.used_by.get(flow.id, 0),
        consumed=fc.consumed if is_output else 0.0,
        remaining=max(0.0, fc.amount - fc.fixed_taken) if is_output else 0.0,
        over_consumed=fc.over_consumed if is_output else False,
        factor=fc.factor, factor_unit=fc.factor_unit, emission=fc.emission,
        share=fc.share,
    )


def build_project_detail(project: Project, calc: Optional[ProjectCalc] = None) -> ProjectDetailOut:
    calc = calc or evaluate_project(project)
    process_outs: List[ProcessOut] = []
    ref_flow: Optional[Flow] = None

    for proc in project.processes:
        pc = calc.processes[proc.id]
        flow_outs = []
        for f in proc.flows:
            flow_outs.append(flow_to_out(f, calc))
            if f.direction == "output" and f.is_reference_product:
                ref_flow = f                           # the last one wins (there is only one)
        process_outs.append(ProcessOut(
            id=proc.id, project_id=proc.project_id, name=proc.name,
            order_index=proc.order_index, flows=flow_outs,
            process_emission=pc.total,
            direct_emission=pc.direct,
            carried_emission=pc.carried,
            allocation_base=pc.alloc_base,
        ))

    total = calc.total
    pct = {
        str(p.id): (round(calc.processes[p.id].direct / total * 100, 4) if total > 0 else 0.0)
        for p in project.processes
    }
    ref_amount = ref_unit = per_ref = None
    if ref_flow is not None:
        rc = calc.flows[ref_flow.id]
        ref_amount, ref_unit = rc.amount, ref_flow.unit
        per_ref = rc.emission / rc.amount if rc.amount > 0 else None

    return ProjectDetailOut(
        id=project.id, name=project.name, description=project.description,
        created_at=project.created_at, processes=process_outs,
        total_emission=round(total, 4),
        reference_amount=ref_amount, reference_unit=ref_unit,
        emission_per_reference_unit=(round(per_ref, 4) if per_ref is not None else None),
        process_contribution_pct=pct,
    )


migrate_legacy_data()
resync_all_projects()      # bring projects saved by an older version up to date

# ---------------------------------------------------------------------------
# FastAPI app + browser-facing security
# ---------------------------------------------------------------------------

app = FastAPI(title="Carbon LCA API", version="2.1")


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=50)
    password: str = Field(min_length=1, max_length=500)


class PasswordChangeIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=500)
    new_password: str = Field(min_length=1, max_length=500)
    confirm_password: str = Field(min_length=1, max_length=500)
    target_username: Optional[str] = Field(default=None, min_length=1, max_length=50)


def _session_secret() -> bytes:
    secret = os.environ.get("LCA_AUTH_SECRET", "")
    return secret.encode("utf-8") if len(secret) >= 32 else b""


def _encode_session(user: User) -> str:
    payload = json.dumps(
        {"id": user.id, "username": user.username, "role": user.role, "version": user.auth_version,
         "exp": int(dt.datetime.now(dt.timezone.utc).timestamp()) + SESSION_MAX_AGE},
        separators=(",", ":"),
    ).encode("utf-8")
    body = base64.urlsafe_b64encode(payload).rstrip(b"=")
    signature = hmac.new(_session_secret(), body, hashlib.sha256).digest()
    return f"{body.decode('ascii')}.{base64.urlsafe_b64encode(signature).rstrip(b'=').decode('ascii')}"


def _decode_session(token: str) -> Optional[dict]:
    secret = _session_secret()
    if not secret:
        return None
    try:
        body_text, signature_text = token.split(".", 1)
        body = body_text.encode("ascii")
        signature = base64.urlsafe_b64decode(signature_text + "=" * (-len(signature_text) % 4))
        expected = hmac.new(secret, body, hashlib.sha256).digest()
        if not hmac.compare_digest(signature, expected):
            return None
        payload = json.loads(base64.urlsafe_b64decode(body_text + "=" * (-len(body_text) % 4)))
        if (payload.get("role") not in ("admin", "worker")
                or not isinstance(payload.get("id"), int)
                or not isinstance(payload.get("username"), str)
                or not isinstance(payload.get("version"), int)
                or int(payload.get("exp", 0)) <= int(dt.datetime.now(dt.timezone.utc).timestamp())):
            return None
        return payload
    except (ValueError, TypeError, UnicodeDecodeError, json.JSONDecodeError):
        return None


def require_admin(request: Request) -> None:
    if getattr(request.state, "role", None) != "admin":
        raise HTTPException(403, "Administrator access required.")


def _set_session_cookie(response: JSONResponse, request: Request, user: User) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        _encode_session(user),
        max_age=SESSION_MAX_AGE,
        httponly=True,
        secure=request.url.scheme == "https",
        samesite="lax",
        path="/",
    )


# Serve the compiled React application when a production build is present.
# During development Vite serves the UI and proxies /api to this FastAPI app.
if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="frontend-assets")


@app.middleware("http")
async def browser_safety(request: Request, call_next):
    """Refuse state-changing requests that a foreign web page could be making on
    the user's behalf, and keep the app from being framed."""
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if origin:
            own = f"{request.url.scheme}://{request.headers.get('host', '')}"
            if origin != own and origin not in ALLOWED_ORIGINS:
                return JSONResponse({"detail": "Origin not allowed."}, status_code=403)
        ctype = request.headers.get("content-type", "")
        has_body = request.headers.get("content-length", "0") not in ("", "0") or "transfer-encoding" in request.headers
        if has_body and not ctype.lower().startswith("application/json"):
            return JSONResponse({"detail": "Send JSON (Content-Type: application/json)."}, status_code=415)
    path = request.url.path
    if path.startswith("/api/") and path not in ("/api/auth/login", "/api/auth/logout", "/api/health"):
        session = _decode_session(request.cookies.get(SESSION_COOKIE, ""))
        if not session:
            return JSONResponse({"detail": "Sign in to continue."}, status_code=401)
        with SessionLocal() as db:
            user = db.get(User, session["id"])
            if (not user or user.username != session["username"] or user.role != session["role"]
                    or user.auth_version != session["version"]):
                return JSONResponse({"detail": "Your session has expired. Sign in again."}, status_code=401)
            request.state.user_id = user.id
            request.state.username = user.username
            request.state.role = user.role
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store")
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type"],
)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=ALLOWED_HOSTS)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    """422 with readable messages only. (FastAPI's default echoes the rejected value
    back, which fails to serialise for NaN/Infinity and used to turn into a 500.)"""
    errors = [
        {"loc": [str(x) for x in e.get("loc", [])], "msg": str(e.get("msg", "Invalid value")), "type": str(e.get("type", "invalid"))}
        for e in exc.errors()
    ]
    return JSONResponse({"detail": errors}, status_code=422)


@app.get("/", include_in_schema=False)
def root():
    if FRONTEND_INDEX.is_file():
        return FileResponse(FRONTEND_INDEX, media_type="text/html", headers={"Cache-Control": "no-store"})
    return JSONResponse({
        "status": "ok",
        "message": "FastAPI is running. Start the React frontend with `cd frontend && npm run dev`, or build it with `npm run build`.",
        "api_docs": "/docs",
    })


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/auth/login")
def login(payload: LoginIn, request: Request):
    if not _session_secret():
        raise HTTPException(503, "Authentication is not configured. Set LCA_AUTH_SECRET and at least one role password.")
    username = payload.username.strip().lower()
    with SessionLocal() as db:
        user = db.query(User).filter(User.username == username).first()
        if not user or not _verify_password(payload.password, user.password_hash):
            raise HTTPException(401, "Invalid username or password.")
        response = JSONResponse({"role": user.role, "username": user.username})
        _set_session_cookie(response, request, user)
        return response


@app.get("/api/auth/me")
def current_user(request: Request):
    return {"role": request.state.role, "username": request.state.username}


@app.get("/api/auth/workers", dependencies=[Depends(require_admin)])
def list_workers(db: Session = Depends(get_db)):
    rows = db.query(User.username).filter(User.role == "worker").order_by(User.username).all()
    return [{"username": row[0]} for row in rows]


@app.delete("/api/auth/workers/{username}", dependencies=[Depends(require_admin)])
def delete_worker(username: str, request: Request, db: Session = Depends(get_db)):
    normalized_username = username.strip().lower()
    if not re.fullmatch(r"[a-z0-9._-]{3,50}", normalized_username):
        raise HTTPException(400, "Invalid worker username.")

    actor = db.get(User, request.state.user_id)
    if not actor or actor.role != "admin":
        raise HTTPException(403, "Administrator access required.")
    if normalized_username == actor.username:
        raise HTTPException(400, "Administrators cannot delete their own account.")

    target = db.query(User).filter(User.username == normalized_username).first()
    if not target:
        raise HTTPException(404, "Worker account not found.")
    if target.role != "worker":
        raise HTTPException(409, "Only worker accounts can be deleted.")

    transferred_projects = db.query(Project).filter(Project.owner_id == target.id).update(
        {Project.owner_id: actor.id}, synchronize_session=False
    )
    db.delete(target)
    db.commit()
    return {"username": target.username, "transferred_projects": transferred_projects}


@app.post("/api/auth/password")
def change_password(payload: PasswordChangeIn, request: Request):
    if payload.new_password != payload.confirm_password:
        raise HTTPException(400, "The new passwords do not match.")
    if (len(payload.new_password) < 12
            or not re.search(r"[A-Za-z]", payload.new_password)
            or not re.search(r"\d", payload.new_password)):
        raise HTTPException(400, "Use at least 12 characters, including a letter and a number.")

    with SessionLocal() as db:
        actor = db.get(User, request.state.user_id)
        if not actor or not _verify_password(payload.current_password, actor.password_hash):
            raise HTTPException(401, "The current password is incorrect.")

        if payload.target_username is not None:
            if actor.role != "admin":
                raise HTTPException(403, "Workers can only change their own password.")
            username = payload.target_username.strip().lower()
            if not re.fullmatch(r"[a-z0-9._-]{3,50}", username):
                raise HTTPException(400, "Use 3–50 letters, numbers, dots, underscores or hyphens for the worker username.")
            if username == actor.username:
                raise HTTPException(400, "Use the self-service option to change your own password.")
            target = db.query(User).filter(User.username == username).first()
            created = target is None
            if target and target.role != "worker":
                raise HTTPException(409, "That username does not belong to a worker.")
            if not target:
                target = User(username=username, role="worker", password_hash="", auth_version=0)
                db.add(target)
            target.password_hash = _hash_password(payload.new_password)
            target.auth_version = (target.auth_version or 0) + 1
            db.commit()
            return {"username": target.username, "created": created}

        actor.password_hash = _hash_password(payload.new_password)
        actor.auth_version += 1
        db.commit()
        response = JSONResponse({"username": actor.username, "changed": True})
        _set_session_cookie(response, request, actor)
        return response


@app.post("/api/auth/logout")
def logout():
    response = JSONResponse({"ok": True})
    response.delete_cookie(SESSION_COOKIE, path="/", httponly=True, samesite="lax")
    return response


# ---- Inventory / emission factors -----------------------------------------

@app.get("/api/inventory", response_model=List[EmissionFactorOut], dependencies=[Depends(require_admin)])
def list_inventory(request: Request, search: str = "", db: Session = Depends(get_db)):
    q = db.query(EmissionFactor)
    # Products made by other users' studies are private to those studies.
    mine = db.query(Flow.inventory_id).join(Process, Flow.process_id == Process.id)\
        .join(Project, Process.project_id == Project.id)\
        .filter(Flow.direction == "output", Flow.inventory_id.isnot(None),
                Project.owner_id == request.state.user_id)
    q = q.filter((EmissionFactor.category != AUTO_CATEGORY) | EmissionFactor.id.in_(mine))
    if search:
        q = q.filter(EmissionFactor.name.ilike(f"%{like_escape(search)}%", escape="\\"))
    return q.order_by(EmissionFactor.name).all()


@app.post("/api/inventory", response_model=EmissionFactorOut, dependencies=[Depends(require_admin)])
def add_inventory(item: EmissionFactorIn, db: Session = Depends(get_db)):
    name = clean_name(item.name)
    unit = clean_unit(item.unit)
    if find_item(db, name):
        raise HTTPException(400, "An inventory item with this name already exists.")
    ef = EmissionFactor(
        name=name, unit=unit, factor=item.factor, factor_unit=factor_unit_for(unit),
        category=item.category or "custom", source=item.source or "user-added",
    )
    db.add(ef)
    db.commit()
    db.refresh(ef)
    return ef


@app.put("/api/inventory/{item_id}", response_model=EmissionFactorOut, dependencies=[Depends(require_admin)])
def update_inventory(item_id: int, payload: EmissionFactorIn, db: Session = Depends(get_db)):
    """Edit an inventory item — e.g. fix a placeholder factor. Existing flows
    that reference this item automatically pick up the new factor, since
    emissions are computed live from the linked inventory record.

    Items created automatically from a process output (category
    'process output') have a calculated factor: name can be changed, but the
    factor/unit are always taken from the process that makes them."""
    ef = db.get(EmissionFactor, item_id)
    if not ef:
        raise HTTPException(404, "Not found")
    name = clean_name(payload.name)
    if find_item(db, name, exclude_id=item_id):
        raise HTTPException(400, "Another inventory item already uses this name")
    keeps_auto = ef.category == AUTO_CATEGORY and payload.category == AUTO_CATEGORY
    unit = ef.unit if keeps_auto else clean_unit(payload.unit)
    ef.name = name
    if not keeps_auto:
        unit_changed = unit != ef.unit
        ef.unit = unit
        ef.factor = payload.factor
        ef.factor_unit = factor_unit_for(unit)
        ef.category = payload.category or "custom"
        ef.source = payload.source or "user-edited"
        if unit_changed:      # flows priced by this item follow its unit label (numbers are unchanged)
            for f in db.query(Flow).filter(
                Flow.inventory_id == item_id, Flow.direction == "input", Flow.source_flow_id.is_(None)
            ).all():
                f.unit = unit
    db.commit()
    db.refresh(ef)
    # A changed factor changes the emissions of every project using it.
    if not keeps_auto:
        for (pid,) in db.query(Process.project_id).join(Flow, Flow.process_id == Process.id)\
                .filter(Flow.inventory_id == item_id).distinct().all():
            sync_project(db, pid)
        db.refresh(ef)
    return ef


@app.delete("/api/inventory/{item_id}", dependencies=[Depends(require_admin)])
def delete_inventory(item_id: int, force: bool = False, db: Session = Depends(get_db)):
    """Delete an inventory item. If flows still use it the request is refused
    (409) unless ?force=true, in which case those flows are detached: they
    keep their name and amount but lose this emission factor."""
    ef = db.get(EmissionFactor, item_id)
    if not ef:
        raise HTTPException(404, "Not found")
    used = db.query(Flow).filter(Flow.inventory_id == item_id).all()
    if used and not force:
        n_projects = len({f.process.project_id for f in used})
        raise HTTPException(
            409, f'"{ef.name}" is used by {len(used)} flow(s) in {n_projects} project(s).'
        )
    affected = {f.process.project_id for f in used}
    for f in used:
        f.inventory_id = None
    db.delete(ef)
    db.commit()
    for pid in affected:
        sync_project(db, pid)
    return {"ok": True, "detached_flows": len(used)}


# ---- Projects ---------------------------------------------------------------

@app.post("/api/projects", response_model=ProjectOut)
def create_project(payload: ProjectIn, request: Request, db: Session = Depends(get_db)):
    proj = Project(name=clean_name(payload.name, "Project name"), description=payload.description.strip(),
                   owner_id=request.state.user_id)
    db.add(proj)
    db.commit()
    db.refresh(proj)
    return proj


@app.get("/api/projects", response_model=List[ProjectOut])
def list_projects(request: Request, db: Session = Depends(get_db)):
    return db.query(Project).filter(Project.owner_id == request.state.user_id).order_by(Project.created_at.desc(), Project.id.desc()).all()


@app.get("/api/projects/{project_id}", response_model=ProjectDetailOut)
def get_project(project_id: int, request: Request, db: Session = Depends(get_db)):
    owned_project(db, request, project_id)
    proj = load_project(db, project_id)
    return build_project_detail(proj)


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: int, request: Request, db: Session = Depends(get_db)):
    proj = owned_project(db, request, project_id)
    db.delete(proj)
    db.commit()
    tidy_auto_items(db)
    return {"ok": True}


@app.post("/api/projects/{project_id}/calculate", response_model=ProjectDetailOut)
def calculate_project(project_id: int, request: Request, db: Session = Depends(get_db)):
    owned_project(db, request, project_id)
    sync_project(db, project_id)
    return build_project_detail(load_project(db, project_id))


# ---- Processes ---------------------------------------------------------------

@app.post("/api/projects/{project_id}/processes", response_model=ProcessOut)
def create_process(project_id: int, payload: ProcessIn, request: Request, db: Session = Depends(get_db)):
    proj = owned_project(db, request, project_id)
    name = clean_name(payload.name, "Process name")
    max_order = db.query(func.max(Process.order_index)).filter(
        Process.project_id == project_id
    ).scalar() or 0
    proc = Process(project_id=project_id, name=name, order_index=max_order + 1)
    db.add(proc)
    db.commit()
    db.refresh(proc)
    return ProcessOut(id=proc.id, project_id=proc.project_id, name=proc.name,
                       order_index=proc.order_index, flows=[], process_emission=0.0)


@app.put("/api/processes/{process_id}", response_model=ProcessOut)
def rename_process(process_id: int, payload: ProcessRename, request: Request, db: Session = Depends(get_db)):
    proc = owned_process(db, request, process_id)
    proc.name = clean_name(payload.name, "Process name")
    db.commit()
    detail = build_project_detail(load_project(db, proc.project_id))
    return next(p for p in detail.processes if p.id == process_id)


@app.delete("/api/processes/{process_id}")
def delete_process(process_id: int, request: Request, db: Session = Depends(get_db)):
    """Deleting a process also removes the chained inputs (in later
    processes) that were fed by its outputs — they would have no source."""
    proc = owned_process(db, request, process_id)
    project_id = proc.project_id
    output_ids = [f.id for f in proc.flows if f.direction == "output"]
    removed = 0
    if output_ids:
        for dep in db.query(Flow).filter(Flow.source_flow_id.in_(output_ids)).all():
            db.delete(dep)
            removed += 1
    db.delete(proc)
    db.commit()
    sync_project(db, project_id)
    tidy_auto_items(db)
    return {"ok": True, "removed_dependent_inputs": removed}


@app.get("/api/processes/{process_id}/available-inputs", response_model=List[FlowOut])
def available_inputs(process_id: int, request: Request, db: Session = Depends(get_db)):
    """Outputs of earlier processes in the same project that still have something
    left to take (outputs already chained into this process are left out)."""
    proc = owned_process(db, request, process_id)
    project = load_project(db, proc.project_id)
    calc = evaluate_project(project)
    already = {f.source_flow_id for f in proc.flows
               if f.direction == "input" and f.source_flow_id}
    result: List[FlowOut] = []
    for p in project.processes:
        if p.order_index >= proc.order_index:
            continue
        for f in p.flows:
            if f.direction == "output" and not f.is_burdened and f.id not in already:
                out = flow_to_out(f, calc)
                if out.remaining > _tol(out.amount):
                    result.append(out)
    return result


# ---- Flows ---------------------------------------------------------------

def resolve_or_create_inventory(db: Session, project: Project, inventory_id: Optional[int],
                                 new_name: Optional[str], new_factor: Optional[float],
                                 unit_hint: Optional[str], direction: str) -> Tuple[EmissionFactor, bool]:
    """One search box, one outcome: reuse an existing inventory item, or create
    a new one. Returns (item, created).

    An OUTPUT's item is an 'auto' item whose factor is calculated from its
    process; it belongs to one project, so a project never overwrites another
    project's product of the same name (it gets "name (project)" instead)."""
    if inventory_id:
        inv = db.get(EmissionFactor, inventory_id)
        if not inv:
            raise HTTPException(404, "Inventory item not found")
        return inv, False
    name = clean_name(new_name)
    unit = clean_unit(unit_hint) if unit_hint else "kg"

    if direction == "output":
        candidate, n = name, 1
        while True:
            item = find_item(db, candidate)
            if item is None:
                inv = EmissionFactor(name=candidate, unit=unit, factor=0.0, factor_unit=factor_unit_for(unit),
                                     category=AUTO_CATEGORY, source=AUTO_SOURCE)
                db.add(inv)
                db.flush()
                return inv, True
            if item.category != AUTO_CATEGORY or not has_output_elsewhere(db, item.id, project.id):
                return item, False
            n += 1
            tag = project.name if n == 2 else f"{project.name} {n - 1}"
            candidate = f"{name} ({tag})"[:MAX_NAME]

    existing = find_item(db, name)
    if existing:
        if new_factor is not None:
            # A factor was typed for something that already exists: don't
            # silently ignore it, and don't overwrite the shared factor.
            raise HTTPException(
                409,
                f'"{existing.name}" already exists in the inventory '
                f'({existing.factor:g} {existing.factor_unit}). Pick it from the list instead.',
            )
        return existing, False
    inv = EmissionFactor(
        name=name, unit=unit,
        factor=new_factor if new_factor is not None else 0.0,
        factor_unit=factor_unit_for(unit), category="custom",
        source="user-added" if new_factor is not None else PLACEHOLDER_SOURCE,
    )
    db.add(inv)
    db.flush()
    return inv, True


def check_unit(inv: EmissionFactor, unit: Optional[str]) -> str:
    """A flow priced by an inventory item must use that item's unit."""
    if unit and norm_unit(unit) != norm_unit(inv.unit):
        raise HTTPException(
            400,
            f'"{inv.name}" is priced per {inv.unit} ({inv.factor_unit}); got "{unit.strip()}". '
            f'Use {inv.unit}, or add an inventory item priced per {unit.strip()}.',
        )
    return inv.unit


def clear_other_references(db: Session, project_id: int, keep_flow_id: int) -> None:
    for f in db.query(Flow).join(Process, Flow.process_id == Process.id).filter(
        Process.project_id == project_id, Flow.is_reference_product.is_(True), Flow.id != keep_flow_id
    ).all():
        f.is_reference_product = False


@app.post("/api/processes/{process_id}/flows", response_model=FlowOut)
def add_flow(process_id: int, payload: FlowIn, request: Request, db: Session = Depends(get_db)):
    proc = owned_process(db, request, process_id)
    project = load_project(db, proc.project_id)

    # An output is always a NEW product of this process: it is never attached
    # to an existing inventory factor or chained from another output.
    if payload.direction == "output" and (payload.inventory_id or payload.source_flow_id):
        raise HTTPException(400, "An output must be a new item; give new_inventory_name.")

    if request.state.role == "worker":
        if payload.inventory_id:
            raise HTTPException(403, "Workers can only add inventory items through a process flow.")
        if payload.new_inventory_name:
            if find_item(db, payload.new_inventory_name):
                raise HTTPException(409, "That item already exists. Ask an administrator to select or update it.")
        elif not payload.source_flow_id:
            raise HTTPException(403, "Workers can only add a new item or link an earlier process output.")

    routes = [bool(payload.inventory_id), bool((payload.new_inventory_name or "").strip()), bool(payload.source_flow_id)]
    if sum(routes) != 1:
        raise HTTPException(400, "Provide exactly one of inventory_id, new_inventory_name or source_flow_id.")

    is_input = payload.direction == "input"
    is_auto = False
    if not is_input and payload.is_reference_product and not payload.include_in_mass_allocation:
        raise HTTPException(400, "The reference product must be included in mass allocation.")
    if not is_input and not payload.include_in_mass_allocation:
        has_included_output = any(
            flow.direction == "output"
            and not flow.is_burdened
            and flow.include_in_mass_allocation
            for flow in proc.flows
        )
        if not has_included_output:
            raise HTTPException(400, "At least one product output must be included in mass allocation.")

    if payload.source_flow_id:
        # Chaining: take (part of) an earlier output. Name/unit are copied from it.
        if not is_input:
            raise HTTPException(400, "Only inputs can be chained from an earlier output")
        src = db.get(Flow, payload.source_flow_id)
        if not src or src.direction != "output":
            raise HTTPException(400, "source_flow_id must reference an existing output flow")
        if src.is_burdened:
            raise HTTPException(400, "A waste output cannot be chained into another process.")
        if src.process.project_id != proc.project_id or src.process.order_index >= proc.order_index:
            raise HTTPException(400, "source_flow_id must be an output of an earlier process in this project")
        if db.query(Flow).filter(Flow.process_id == process_id, Flow.source_flow_id == src.id).first():
            raise HTTPException(400, f'"{src.name}" is already chained into this process (edit its amount instead)')
        sc = evaluate_project(project).flows[src.id]
        left = max(0.0, sc.amount - sc.fixed_taken)
        if payload.amount is None:
            amount, is_auto = src.amount, True            # take what is left
        else:
            if payload.amount <= 0:
                raise HTTPException(400, "The amount to take must be greater than 0.")
            if payload.amount > left + _tol(sc.amount):
                raise HTTPException(400, f'Only {left:g} {src.unit} of "{src.name}" is left to take.')
            amount = payload.amount
        name, unit, inventory_id = src.name, src.unit, src.inventory_id
    else:
        if is_input:
            if payload.amount is None:
                raise HTTPException(400, "amount is required for input flows")
            if payload.amount < 0:
                raise HTTPException(400, "The amount cannot be negative.")
        elif payload.amount is not None and payload.amount <= 0:
            raise HTTPException(400, "The output amount must be greater than 0.")
        inv, created = resolve_or_create_inventory(
            db, project, payload.inventory_id, payload.new_inventory_name,
            payload.new_inventory_factor, payload.unit, payload.direction,
        )
        name, inventory_id = inv.name, inv.id
        if not is_input and payload.new_inventory_name and inv.category == AUTO_CATEGORY:
            name = clean_name(payload.new_inventory_name)      # the flow keeps what was typed
        if is_input and not created:
            unit = check_unit(inv, payload.unit)
        else:
            unit = clean_unit(payload.unit) if payload.unit else inv.unit
        if payload.amount is not None:
            amount = payload.amount                        # typed in: a fixed amount
        else:
            amount, is_auto = 0.0, True                    # outputs only: "auto"

    flow = Flow(
        process_id=process_id, direction=payload.direction, name=name,
        amount=amount, unit=unit, inventory_id=inventory_id,
        source_flow_id=payload.source_flow_id,
        is_burdened=is_input,
        is_reference_product=(payload.is_reference_product and not is_input),
        include_in_mass_allocation=(payload.include_in_mass_allocation if not is_input else True),
        is_auto_output=is_auto,
    )
    db.add(flow)
    db.flush()
    if flow.is_reference_product:
        clear_other_references(db, proc.project_id, flow.id)
    db.commit()

    calc = sync_project(db, proc.project_id)
    db.refresh(flow)
    return flow_to_out(flow, calc)


@app.put("/api/flows/{flow_id}", response_model=FlowOut)
def update_flow(flow_id: int, payload: FlowUpdate, request: Request, db: Session = Depends(get_db)):
    flow = owned_flow(db, request, flow_id)
    if flow.direction == "output" and payload.inventory_id is not None:
        raise HTTPException(400, "An output cannot be attached to an existing inventory item.")
    if request.state.role == "worker" and "inventory_id" in payload.model_fields_set:
        raise HTTPException(403, "Workers cannot attach existing inventory items to a flow.")
    project_id = flow.process.project_id
    fields = payload.model_dump(exclude_unset=True)
    is_input = flow.direction == "input"
    src = db.get(Flow, flow.source_flow_id) if (is_input and flow.source_flow_id) else None
    chained = src is not None                              # a link whose source still exists

    if "name" in fields:
        fields["name"] = clean_name(fields["name"])

    if "amount" in fields:
        a = fields["amount"]
        if a is None:
            raise HTTPException(400, "amount cannot be empty")
        if flow.direction == "output" and a <= 0:
            raise HTTPException(400, "The output amount must be greater than 0.")
        if chained:
            if a <= 0:
                raise HTTPException(400, "The amount to take must be greater than 0.")
            sc = evaluate_project(load_project(db, project_id)).flows[src.id]
            fixed_others = sc.fixed_taken - (0.0 if flow.is_auto_output else flow.amount)
            left = max(0.0, sc.amount - fixed_others)
            if a > left + _tol(sc.amount):
                raise HTTPException(400, f'Only {left:g} {src.unit} of "{src.name}" is left to take.')
            fields.setdefault("is_auto_output", False)     # a typed amount is fixed
        elif is_input and a < 0:
            raise HTTPException(400, "The amount cannot be negative.")
        elif flow.direction == "output" and flow.is_auto_output and "is_auto_output" not in fields:
            fields["is_auto_output"] = False               # a typed amount is fixed

    if "is_auto_output" in fields and not (flow.direction == "output" or chained):
        raise HTTPException(400, "Only outputs and chained inputs can have an automatic amount.")
    if fields.get("is_reference_product") and flow.direction != "output":
        raise HTTPException(400, "Only an output can be the reference product.")
    if "include_in_mass_allocation" in fields and flow.direction != "output":
        raise HTTPException(400, "Only an output can be included in mass allocation.")
    if flow.direction == "output":
        target_burdened = fields.get("is_burdened", flow.is_burdened)
        target_included = fields.get("include_in_mass_allocation", flow.include_in_mass_allocation)
        target_reference = fields.get("is_reference_product", flow.is_reference_product)
        if target_reference and (target_burdened or not target_included):
            raise HTTPException(400, "The reference product must be included in mass allocation.")
        if target_burdened or not target_included:
            other_outputs = db.query(Flow.id).filter(
                Flow.process_id == flow.process_id,
                Flow.direction == "output",
                Flow.is_burdened.is_(False),
                Flow.id != flow.id,
            )
            has_other_included = other_outputs.filter(
                Flow.include_in_mass_allocation.is_(True)
            ).first() is not None
            has_other_product = other_outputs.first() is not None
            products_after = not target_burdened or has_other_product
            if products_after and not has_other_included:
                raise HTTPException(
                    400,
                    "At least one product output must remain included in mass allocation.",
                )

    if "unit" in fields:
        unit = clean_unit(fields["unit"])
        if chained:
            raise HTTPException(400, "A chained input uses the unit of the output it comes from.")
        if is_input and flow.inventory_id:
            current_item = db.get(EmissionFactor, flow.inventory_id)
            if current_item is not None:
                unit = check_unit(current_item, unit)          # stored as the item's own spelling
        fields["unit"] = unit
    if fields.get("inventory_id") is not None:
        inv = db.get(EmissionFactor, fields["inventory_id"])
        if not inv:
            raise HTTPException(404, "Inventory item not found")
        if is_input and not chained:
            check_unit(inv, fields.get("unit", flow.unit))

    for attr, value in fields.items():
        setattr(flow, attr, value)
    if fields.get("is_reference_product"):
        db.flush()
        clear_other_references(db, project_id, flow.id)
    if flow.direction == "output" and ("name" in fields or "unit" in fields):
        for dep in db.query(Flow).filter(Flow.source_flow_id == flow.id).all():
            if "name" in fields:
                dep.name = fields["name"]
            if "unit" in fields:
                dep.unit = fields["unit"]
    db.commit()

    calc = sync_project(db, project_id)
    if "inventory_id" in fields:
        tidy_auto_items(db)
    db.refresh(flow)
    return flow_to_out(flow, calc)


@app.delete("/api/flows/{flow_id}")
def delete_flow(flow_id: int, request: Request, db: Session = Depends(get_db)):
    """Deleting an output also removes the chained inputs (in later
    processes) that were fed by it — they would have no source."""
    flow = owned_flow(db, request, flow_id)
    project_id = flow.process.project_id
    removed = 0
    if flow.direction == "output":
        if not flow.is_burdened and flow.include_in_mass_allocation:
            other_outputs = db.query(Flow.id).filter(
                Flow.process_id == flow.process_id,
                Flow.direction == "output",
                Flow.is_burdened.is_(False),
                Flow.id != flow.id,
            )
            has_other_product = other_outputs.first() is not None
            has_other_included = other_outputs.filter(
                Flow.include_in_mass_allocation.is_(True)
            ).first() is not None
            if has_other_product and not has_other_included:
                raise HTTPException(
                    400,
                    "Include another product output in mass allocation before removing this one.",
                )
        for dep in db.query(Flow).filter(Flow.source_flow_id == flow.id).all():
            db.delete(dep)
            removed += 1
    db.delete(flow)
    db.commit()
    sync_project(db, project_id)
    tidy_auto_items(db)
    return {"ok": True, "removed_dependent_inputs": removed}