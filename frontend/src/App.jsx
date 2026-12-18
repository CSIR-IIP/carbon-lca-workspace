import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  ArrowRight,
  ArrowUpRight,
  Calculator,
  CaretDown,
  ChartDonut,
  Check,
  CircleNotch,
  Database,
  Factory,
  FlowArrow,
  Gauge,
  Info,
  Key,
  Leaf,
  LinkSimple,
  MagnifyingGlass,
  Moon,
  Sun,
  Package,
  PencilSimple,
  Plus,
  SlidersHorizontal,
  SquaresFour,
  SignIn,
  SignOut,
  Stack,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { api, formatCompact, formatNumber, json, sumByUnit } from './api.js';
import { exportInventory, exportProcess, importedFactorPayload, parseEmissionFactorFile } from './efInventory.js';

const pageVariants = {
  initial: { opacity: 0, y: 14, filter: 'blur(7px)' },
  animate: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: 0.55, ease: [0.22, 1, 0.36, 1] } },
  exit: { opacity: 0, y: -8, transition: { duration: 0.2 } },
};

const staleApiMessage = 'The backend is out of date and has no login endpoint. Restart it from this project, then reload.';

function useToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const push = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { toast, push, dismiss: () => setToast(null) };
}

function GlassButton({ children, onClick, variant = 'ghost', size = 'md', disabled, className = '', type = 'button', title, ...rest }) {
  return (
    <button
      className={`glass-button ${variant} ${size} ${className}`.trim()}
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      {...rest}
    >
      {children}
    </button>
  );
}

function IconButton({ label, onClick, children, danger = false, disabled = false }) {
  return (
    <button
      type="button"
      className={`icon-button${danger ? ' danger' : ''}`}
      aria-label={label}
      data-tip={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function Field({ label, children, hint, error, className = '' }) {
  return (
    <label className={`field ${className}`}>
      <span className="field-label">{label}</span>
      {children}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error" role="alert">{error}</span>}
    </label>
  );
}

function useFocusTrap(ref) {
  // Read the opener during the first render, before any child steals focus.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const node = ref.current;
    const focusables = () => [...(node?.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])') || [])].filter((el) => el.offsetParent !== null);
    const onKey = (event) => {
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
    };
  }, [ref, opener]);
}

function ConfirmModal({ title, body, confirmLabel, onConfirm, onCancel }) {
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="modal-form">
        <p className="confirm-body">{body}</p>
        <div className="modal-actions">
          <GlassButton onClick={onCancel}>Cancel</GlassButton>
          <GlassButton variant="danger" onClick={onConfirm}><Trash size={16} /> {confirmLabel}</GlassButton>
        </div>
      </div>
    </Modal>
  );
}

function SearchSelect({ label, items, value, onChange, placeholder = 'Type to search…', emptyText = 'No match. Try a different word.' }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const selected = items.find((item) => String(item.id) === String(value));
  const needle = query.trim().toLowerCase();
  const labelFor = (item) => item.activityName
    ? `${item.activityName} — ${item.referenceProductName || item.name} (${item.geography || '—'})`
    : item.name;
  const shown = items.filter((item) => !needle || `${item.name} ${item.activityName} ${item.referenceProductName} ${item.geography} ${item.activityUuidProductUuid} ${item.method} ${item.category} ${item.indicator}`.toLowerCase().includes(needle)).slice(0, 50);
  const listId = useRef(`ss-${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <div className="field search-select">
      <label className="field-label" htmlFor={`${listId}-input`}>{label}</label>
      <input
        id={`${listId}-input`}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        autoFocus
        value={open ? query : (selected ? labelFor(selected) : query)}
        placeholder={selected ? '' : placeholder}
        onFocus={() => { setOpen(true); setQuery(''); }}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); if (value) onChange(''); }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); }
          if (event.key === 'Enter' && open && shown.length) { event.preventDefault(); onChange(String(shown[0].id)); setOpen(false); setQuery(''); }
        }}
        onBlur={() => window.setTimeout(() => setOpen(false), 120)}
      />
      {open && (
        <ul className="search-select-list" id={listId} role="listbox">
          {shown.map((item) => (
            <li key={item.id} role="option" aria-selected={String(item.id) === String(value)}>
              <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(String(item.id)); setOpen(false); setQuery(''); }}>
                {labelFor(item)}<small>{item.inventory_source} · {formatNumber(item.kgCo2Eq, 5)} kg CO2-Eq</small>
              </button>
            </li>
          ))}
          {!shown.length && <li className="search-select-empty">{emptyText}</li>}
        </ul>
      )}
    </div>
  );
}

function Modal({ title, subtitle, onClose, children, wide = false }) {
  const closeRef = useRef(null);
  const shellRef = useRef(null);
  useFocusTrap(shellRef);
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <motion.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <motion.section
        ref={shellRef}
        className={`modal-shell glass-panel${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        initial={{ opacity: 0, y: 18, scale: 0.975 }}
        animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.28, ease: [0.22, 1, 0.36, 1] } }}
        exit={{ opacity: 0, y: 10, scale: 0.985, transition: { duration: 0.16 } }}
      >
        <div className="modal-head">
          <div>
            <h2 id="modal-title">{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton label="Close dialog" onClick={onClose}><X size={18} /></IconButton>
        </div>
        {children}
      </motion.section>
    </motion.div>
  );
}

function Toast({ toast, onClose }) {
  if (!toast) return null;
  const isError = toast.type === 'error';
  return (
    <motion.div className={`toast glass-panel ${isError ? 'toast-error' : ''}`} role={isError ? 'alert' : 'status'} initial={{ opacity: 0, y: 18, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12 }}>
      <span className="toast-icon">{isError ? <WarningCircle size={18} /> : <Check size={18} />}</span>
      <span>{toast.message}</span>
      <IconButton label="Dismiss notification" onClick={onClose}><X size={15} /></IconButton>
    </motion.div>
  );
}

function LoadingSurface() {
  return (
    <div className="loading-screen">
      <div className="loading-mark"><Leaf size={23} weight="fill" /></div>
      <div className="loading-copy"><span className="eyebrow">CARBON LCA WORKSPACE</span><strong>Preparing your impact view</strong><span>Connecting to the study database…</span></div>
      <div className="loading-line"><i /></div>
    </div>
  );
}

function LoginPage({ onLogin, theme, onToggleTheme, authError }) {
  const [role, setRole] = useState('worker');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (!email.trim() || !email.includes('@')) { setError('Enter your registered email address.'); return; }
    if (!password) { setError('Enter your password to sign in.'); return; }
    setBusy(true);
    try {
      await onLogin(email.trim(), password, role);
    } catch (loginError) {
      setError(loginError.message || 'We couldn’t sign you in. Check your details and try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className={`login-shell theme-${theme}`} data-theme={theme} id="login">
      <div className="scene-backdrop" aria-hidden="true" />
      <button className="login-theme-toggle" type="button" onClick={onToggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
        {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
      </button>
      <motion.section className="login-layout" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}>
        <div className="login-intro">
          <a className="brand-lockup" href="#login" aria-label="Carbon LCA">
            <BrandMark />
            <span><strong>carbon<span>.</span>lca</strong><small>IMPACT WORKSPACE</small></span>
          </a>
          <span className="eyebrow">CARBON LCA WORKSPACE</span>
          <h1>Make every<br /><em>process count.</em></h1>
          <p>Model your process chain and understand its environmental impact, one clear step at a time.</p>
        </div>
        <form className="login-card glass-panel" onSubmit={submit}>
          <div className="login-card-heading">
            <span className="login-icon"><Leaf size={21} weight="fill" /></span>
            <div><h2>Welcome back</h2><p>Sign in to continue to your workspace.</p></div>
          </div>
          <fieldset className="role-picker">
            <legend>Sign in as</legend>
            <button type="button" className={role === 'worker' ? 'selected' : ''} onClick={() => { setRole('worker'); setEmail(''); setError(''); }}><FlowArrow size={16} />Worker</button>
            <button type="button" className={role === 'admin' ? 'selected' : ''} onClick={() => { setRole('admin'); setEmail(''); setError(''); }}><Check size={16} />Administrator</button>
          </fieldset>
          <Field label="Email address">
            <input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@organisation.org" maxLength={254} />
          </Field>
          <Field label="Password" error={error || authError}>
            <input autoFocus type="password" autoComplete="current-password" value={password} onChange={(event) => { setPassword(event.target.value); setError(''); }} />
          </Field>
          <GlassButton variant="primary" type="submit" className="login-submit" disabled={busy} aria-busy={busy}>
            {busy ? <CircleNotch className="spin" size={17} /> : <SignIn size={17} />} Sign in
          </GlassButton>
          <div className="login-access-note"><Check size={14} /> Accounts are provisioned by your workspace administrator.</div>
        </form>
      </motion.section>
    </main>
  );
}

function Greeting() {
  return 'PROCESS-BASED LCA';
}

function BrandMark() {
  return <div className="brand-mark"><Leaf size={21} weight="fill" /></div>;
}

function TopBar({ view, setView, onSearch, theme, onToggleTheme, role, onLogout, onAccount }) {
  const nav = [
    { id: 'processes', label: 'Process chain', icon: FlowArrow },
    { id: 'overview', label: 'Overview', icon: SquaresFour },
    { id: 'inventory', label: 'Inventory', icon: Database },
  ];
  return (
    <header className="topbar">
      <a className="brand-lockup" href="#top" aria-label="Carbon LCA home" onClick={() => setView('processes')}>
        <BrandMark />
        <span><strong>carbon<span>.</span>lca</strong><small>IMPACT WORKSPACE</small></span>
      </a>
      <nav className="nav-island glass-panel" aria-label="Main navigation">
        {nav.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className={`nav-link ${view === id ? 'active' : ''}`} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
            <Icon size={18} weight="regular" /><span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="topbar-tools">
        <button className="theme-toggle glass-panel" type="button" onClick={onToggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'night'} mode`} aria-pressed={theme === 'light'}>
          {theme === 'dark' ? <Sun size={17} weight="duotone" /> : <Moon size={17} weight="duotone" />}
          <span>{theme === 'dark' ? 'Light' : 'Night'}</span>
        </button>
        <IconButton label="Search processes" onClick={onSearch}><MagnifyingGlass size={18} /></IconButton>
        <IconButton label="Account settings" onClick={onAccount}><Key size={18} /></IconButton>
        <span className={`role-badge ${role}`}>{role === 'admin' ? 'Admin' : 'Worker'}</span>
        <button className="logout-button" type="button" onClick={onLogout}><SignOut size={16} /><span>Sign out</span></button>
      </div>
    </header>
  );
}


function WelcomeHeader({ project, projects, projectId, onSelectProject, onCreate, onDelete, canManageStudies }) {
  return (
    <section className="welcome-row">
      <div className="welcome-copy">
        <div className="greeting"><span className="greeting-dot" />{Greeting()}</div>
        <h1>Carbon LCA <em>studies</em></h1>
      </div>
      <div className="welcome-actions glass-panel">
        <div className="project-context">
          <span className="eyebrow">ACTIVE STUDY</span>
          <div className="project-select-wrap">
            <select aria-label="Active study" value={projectId || ''} onChange={(event) => onSelectProject(Number(event.target.value))}>
              {!projects.length && <option value="">No studies yet</option>}
              {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <CaretDown size={16} />
          </div>
          <span className="context-sub">{project?.description || 'Process-based life cycle assessment'}</span>
        </div>
        {canManageStudies && <div className="welcome-buttons">
          <GlassButton className="new-study-button" onClick={onCreate}><Plus size={18} weight="regular" />New study</GlassButton>
          {project && <IconButton label="Delete this study" danger onClick={onDelete}><Trash size={17} /></IconButton>}
        </div>}
      </div>
    </section>
  );
}

function MetricCard({ icon: Icon, label, value, unit, foot, accent = false, index = 0 }) {
  return (
    <motion.article className={`metric-card glass-panel${accent ? ' metric-accent' : ''}`} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0, transition: { delay: index * 0.06, duration: 0.45, ease: [0.22, 1, 0.36, 1] } }}>
      <div className="metric-top"><span className="metric-icon"><Icon size={18} weight="duotone" /></span><span className="metric-label">{label}</span></div>
      <div className="metric-value">{value}<small>{unit}</small></div>
      <div className="metric-foot">{foot}</div>
    </motion.article>
  );
}

function getProjectStats(project, inventory) {
  const processes = project?.processes || [];
  const flows = processes.flatMap((process) => process.flows || []);
  const inputs = flows.filter((flow) => flow.direction === 'input');
  const outputs = flows.filter((flow) => flow.direction === 'output' && !flow.is_burdened);
  const topProcess = [...processes].sort((a, b) => (b.direct_emission || 0) - (a.direct_emission || 0))[0];
  const hasReference = project?.reference_amount !== null && project?.reference_amount !== undefined && project?.reference_unit;
  return {
    processes: processes.length,
    flows: flows.length,
    inputs,
    outputs,
    topProcess,
    inventoryCount: inventory.length,
    hasReference,
  };
}

function ContributionPanel({ project, onPick }) {
  const rows = useMemo(() => {
    const processes = project?.processes || [];
    return [...processes]
      .map((process) => ({ ...process, pct: Number(project?.process_contribution_pct?.[process.id] || 0) }))
      .sort((a, b) => b.pct - a.pct);
  }, [project]);
  const max = Math.max(1, ...rows.map((row) => row.pct));
  return (
    <section className="glass-panel contribution-panel">
      <div className="panel-heading compact-heading"><div><span className="eyebrow">EMISSION SHARE</span><h2>Impact by process</h2></div><ChartDonut size={21} /></div>
      {rows.length === 0 ? <EmptyInline title="No process data" body="Add a process to start mapping the footprint." /> : (
        <div className="contribution-list">
          {rows.slice(0, 5).map((row, index) => (
            <button className="contribution-row" type="button" key={row.id} onClick={() => onPick(row.id)}>
              <span className="contribution-index">0{index + 1}</span>
              <span className="contribution-main"><span className="contribution-name">{row.name}</span><span className="contribution-track"><i style={{ width: `${(row.pct / max) * 100}%` }} /></span></span>
              <strong>{formatNumber(row.pct, 1)}<small>%</small></strong>
            </button>
          ))}
          {rows.length > 5 && <div className="more-rows">+ {rows.length - 5} more process steps</div>}
        </div>
      )}
    </section>
  );
}

function ProcessEmissionsChart({ project }) {
  const rows = project?.processes || [];
  const maximum = Math.max(1, ...rows.map((process) => Math.max(
    Number(process.direct_emission) || 0,
    Number(process.carried_emission) || 0,
  )));
  const chartWidth = Math.max(600, rows.length * 104 + 56);
  const left = 48;
  const plotTop = 18;
  const plotBottom = 164;
  const plotHeight = plotBottom - plotTop;
  const groupWidth = (chartWidth - left - 18) / rows.length;
  const ticks = [maximum, maximum / 2, 0];
  const barHeight = (value) => Math.max(0, (Number(value) || 0) / maximum * plotHeight);

  return (
    <section className="glass-panel emissions-chart-panel">
      <div className="panel-heading compact-heading">
        <div><span className="eyebrow">STAGE COMPARISON</span><h2>Emissions across processes</h2></div>
        <ChartDonut size={21} />
      </div>
      <div className="emissions-chart-legend" aria-hidden="true">
        <span><i className="direct-legend" />Direct</span>
        <span><i className="carried-legend" />Carried</span>
      </div>
      <div className="emissions-chart-scroll">
        <svg
          className="emissions-chart"
          viewBox={`0 0 ${chartWidth} 220`}
          role="img"
          aria-labelledby="emissions-chart-title emissions-chart-description"
        >
          <title id="emissions-chart-title">Direct and carried emissions by process</title>
          <desc id="emissions-chart-description">A grouped bar chart comparing direct and carried kilograms of carbon dioxide equivalent for each process stage.</desc>
          {ticks.map((tick) => {
            const y = plotBottom - (tick / maximum * plotHeight);
            return (
              <g key={tick}>
                <line className="emissions-chart-gridline" x1={left} x2={chartWidth - 14} y1={y} y2={y} />
                <text className="emissions-chart-axis-label" x={left - 8} y={y + 4} textAnchor="end">{formatCompact(tick)}</text>
              </g>
            );
          })}
          {rows.map((process, index) => {
            const center = left + groupWidth * (index + 0.5);
            const directHeight = barHeight(process.direct_emission);
            const carriedHeight = barHeight(process.carried_emission);
            const shortName = process.name.length > 12 ? `${process.name.slice(0, 11)}…` : process.name;
            return (
              <g key={process.id}>
                <rect className="emissions-chart-bar direct-bar" x={center - 22} y={plotBottom - directHeight} width="18" height={directHeight} rx="4">
                  <title>{`${process.name}: ${formatNumber(process.direct_emission, 3)} kg CO₂-eq direct`}</title>
                </rect>
                <rect className="emissions-chart-bar carried-bar" x={center + 4} y={plotBottom - carriedHeight} width="18" height={carriedHeight} rx="4">
                  <title>{`${process.name}: ${formatNumber(process.carried_emission, 3)} kg CO₂-eq carried`}</title>
                </rect>
                <text className="emissions-chart-process-label" x={center} y="190" textAnchor="middle">
                  <title>{process.name}</title>{shortName}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <p className="chart-caption">Direct emissions are added at each stage; carried emissions arrive through linked inputs. Hover over a bar for its exact value.</p>
    </section>
  );
}

function ProcessChainPanel({ project, onPick }) {
  const processes = project?.processes || [];
  return (
    <section className="glass-panel process-chain-panel">
      <div className="panel-heading compact-heading">
        <div><span className="eyebrow">SYSTEM FLOW</span><h2>Process chain</h2></div>
        <span className="breakdown-stage-count"><Stack size={15} />{processes.length} stages</span>
      </div>
      <p className="process-chain-caption">Follow the sequence and select a stage to open its inputs and outputs.</p>
      <div className="process-chain-scroll" role="list" aria-label="Process stages">
        {processes.map((process, index) => {
          const flows = process.flows || [];
          const inputCount = flows.filter((flow) => flow.direction === 'input').length;
          const outputCount = flows.filter((flow) => flow.direction === 'output').length;
          return (
            <div className="process-chain-item" role="listitem" key={process.id}>
              {index > 0 && <ArrowRight className="process-chain-arrow" size={18} aria-hidden="true" />}
              <button className="process-chain-stage" type="button" onClick={() => onPick(process.id)} aria-label={`Open stage ${index + 1}: ${process.name}`}>
                <span className="process-chain-stage-index">STAGE {String(index + 1).padStart(2, '0')}</span>
                <strong title={process.name}>{process.name}</strong>
                <span className="process-chain-flow-counts"><span>{inputCount} inputs</span><span>{outputCount} outputs</span></span>
                <span className="process-chain-impact">{formatCompact(process.process_emission)} <small>kg CO₂-eq impact</small></span>
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function EmptyInline({ title, body, action }) {
  return <div className="empty-inline"><div className="empty-symbol"><Leaf size={18} /></div><strong>{title}</strong><p>{body}</p>{action}</div>;
}

function CalculationInfo() {
  const [open, setOpen] = useState(false);
  return (
    <span className={`calculation-info${open ? ' is-open' : ''}`}>
      <button type="button" className="calculation-info-button" aria-label="About the calculation method" aria-describedby="calculation-method-description" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Info size={16} />
      </button>
      <span id="calculation-method-description" className="calculation-info-popover" role="tooltip">
        Direct process emissions are summed once at project level. Carried emissions follow materials through linked inputs, while each unburdened output receives a mass-based allocation of its process emissions.
      </span>
    </span>
  );
}

function FlowLine({ flow, onUpdate, onDelete, canUnselectAllocation = true }) {
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(String(flow.amount ?? ''));
  const [saving, setSaving] = useState(false);
  const [allocationSaving, setAllocationSaving] = useState(false);
  const [includeInAllocation, setIncludeInAllocation] = useState(flow.include_in_mass_allocation !== false);
  const [error, setError] = useState('');
  const isOutput = flow.direction === 'output';
  useEffect(() => setIncludeInAllocation(flow.include_in_mass_allocation !== false), [flow.include_in_mass_allocation]);
  const commit = async (body) => {
    setSaving(true);
    setError('');
    try {
      await onUpdate(flow.id, body);
      setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  const saveAmount = () => {
    const value = Number(amount);
    if (!Number.isFinite(value) || (isOutput ? value <= 0 : value < 0)) {
      setError(isOutput ? 'Enter an output amount greater than zero.' : 'Enter a valid amount of zero or more.');
      return;
    }
    commit({ amount: value });
  };
  const updateAllocation = async (event) => {
    const included = event.target.checked;
    setIncludeInAllocation(included);
    setAllocationSaving(true);
    setError('');
    try {
      await onUpdate(flow.id, { include_in_mass_allocation: included });
    } catch (err) {
      setIncludeInAllocation(flow.include_in_mass_allocation !== false);
      setError(err.message);
    } finally {
      setAllocationSaving(false);
    }
  };
  return (
    <div className={`flow-line ${isOutput ? 'output-flow' : 'input-flow'}`}>
      <span className="flow-status"><i /></span>
      <div className="flow-main">
        <div className="flow-title-row"><strong>{flow.name}</strong>{flow.is_reference_product && <span className="reference-tag">REFERENCE</span>}{flow.is_carried && <span className="carried-tag"><LinkSimple size={11} /> LINKED</span>}</div>
        <div className="flow-meta">
          <span>{flow.is_auto_output ? 'Auto amount' : `${formatNumber(flow.amount)} ${flow.unit}`}</span>
          {flow.is_carried && <span>Embodied impact carried forward</span>}
          {flow.emission_factor && <span>{flow.emission_factor.method || flow.emission_factor.category || 'Emission factor'} · {flow.emission_factor.geography || 'Global'} · {flow.emission_factor_source || 'Inventory'}</span>}
        </div>
        {flow.emission_factor && (
          <details className="flow-ef-details">
            <summary>Full emission-factor record</summary>
            <dl>
              <div><dt>Method</dt><dd>{flow.emission_factor.method || '—'}</dd></div>
              <div><dt>Category</dt><dd>{flow.emission_factor.category || '—'}</dd></div>
              <div><dt>Indicator</dt><dd>{flow.emission_factor.indicator || '—'}</dd></div>
              <div><dt>Activity UUID_Product UUID</dt><dd>{flow.emission_factor.activityUuidProductUuid || '—'}</dd></div>
              <div><dt>Activity Name</dt><dd>{flow.emission_factor.activityName || flow.name}</dd></div>
              <div><dt>Geography</dt><dd>{flow.emission_factor.geography || '—'}</dd></div>
              <div><dt>Reference Product Name</dt><dd>{flow.emission_factor.referenceProductName || flow.name}</dd></div>
              <div><dt>Reference Product Unit</dt><dd>{flow.emission_factor.referenceProductUnit || flow.unit}</dd></div>
              <div><dt>Reference Product Amount</dt><dd>{flow.emission_factor.referenceProductAmount}</dd></div>
              <div><dt>kg CO2-Eq</dt><dd>{formatNumber(flow.emission_factor.kgCo2Eq, 7)}</dd></div>
              <div><dt>Source</dt><dd>{flow.emission_factor_source || 'Inventory'}</dd></div>
              <div><dt>Calculated for this input</dt><dd>{formatNumber(flow.emission, 7)} kg CO2-Eq</dd></div>
            </dl>
          </details>
        )}
        {isOutput && !flow.is_burdened && (
          <label className="switch-row allocation-toggle output-allocation-toggle">
            <input
              type="checkbox"
              checked={includeInAllocation}
              disabled={allocationSaving || flow.is_reference_product || (includeInAllocation && !canUnselectAllocation)}
              onChange={updateAllocation}
              aria-label={`Include ${flow.name} in mass allocation`}
            />
            <span>
              <strong>Include in mass allocation</strong>
              <small>
                {flow.is_reference_product
                  ? 'The reference product must remain included.'
                  : includeInAllocation
                    ? canUnselectAllocation ? 'Included outputs share process emissions by mass.' : 'At least one output must remain included.'
                    : 'This output stays available downstream but carries no allocated emissions.'}
              </small>
            </span>
          </label>
        )}
        {error && <div className="inline-error" role="alert">{error}</div>}
        {editing && (
          <div className="inline-edit-row">
            <input aria-label={`Amount for ${flow.name}`} type="number" min={isOutput ? '0.000001' : '0'} step="any" value={amount} onChange={(event) => { setAmount(event.target.value); setError(''); }} onKeyDown={(event) => { if (event.key === 'Enter') saveAmount(); if (event.key === 'Escape') setEditing(false); }} autoFocus />
            <span className="edit-unit">{flow.unit}</span>
            <GlassButton variant="primary" size="sm" onClick={saveAmount} disabled={saving}>{saving ? <CircleNotch className="spin" size={15} /> : <Check size={15} />} Save</GlassButton>
            {flow.is_auto_output && <GlassButton size="sm" onClick={() => commit({ is_auto_output: false, amount: Number(amount) || flow.amount })} disabled={saving}>Keep fixed</GlassButton>}
            {!flow.is_auto_output && flow.is_carried && <GlassButton size="sm" onClick={() => commit({ is_auto_output: true })} disabled={saving}>Use remaining</GlassButton>}
            <GlassButton size="sm" onClick={() => { setEditing(false); setError(''); }}>Cancel</GlassButton>
          </div>
        )}
      </div>
      <div className="flow-actions">
        {!editing && <IconButton label={`Edit ${flow.name}`} onClick={() => { setAmount(String(Number(flow.amount).toFixed(6))); setEditing(true); }}><PencilSimple size={15} /></IconButton>}
        <IconButton label={`Delete ${flow.name}`} danger onClick={() => onDelete(flow)}><Trash size={15} /></IconButton>
      </div>
      {isOutput && flow.over_consumed && <div className="flow-footnote warning"><WarningCircle size={12} /> Downstream claims exceed this output and are proportionally scaled.</div>}
    </div>
  );
}

function ProcessCard({ process, index, project, onRefresh, onAddFlow, onRename, onDeleteProcess, onUpdateFlow, onDeleteFlow, isOpen, onToggle }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(process.name);
  const [savingName, setSavingName] = useState(false);
  useEffect(() => setName(process.name), [process.name]);
  const inputs = process.flows.filter((flow) => flow.direction === 'input');
  const outputs = process.flows.filter((flow) => flow.direction === 'output');
  const includedOutputCount = outputs.filter((flow) => !flow.is_burdened && flow.include_in_mass_allocation !== false).length;
  const percent = Number(project.process_contribution_pct?.[process.id] || 0);
  const saveName = async (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    setSavingName(true);
    try { await onRename(process.id, name.trim()); setRenaming(false); }
    finally { setSavingName(false); }
  };
  return (
    <motion.article className={`process-card glass-panel ${isOpen ? 'is-open' : ''}`} layout initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0, transition: { delay: Math.min(index * 0.045, 0.22), duration: 0.4, ease: [0.22, 1, 0.36, 1] } }}>
      <div className="process-card-top">
        <div className="process-number">{String(index + 1).padStart(2, '0')}</div>
        <button className="process-title-button" type="button" aria-expanded={isOpen} onClick={onToggle}>
          <span className="process-name">{process.name}</span>
          <span className="process-caption">{inputs.length} input{inputs.length === 1 ? '' : 's'} <i /> {outputs.length} output{outputs.length === 1 ? '' : 's'}</span>
        </button>
        <div className="process-figure"><strong>{formatNumber(process.direct_emission, 3)}</strong><span>kg CO₂-eq direct</span></div>
        <div className="process-share"><span style={{ height: `${Math.max(8, Math.min(100, percent))}%` }} /><b>{formatNumber(percent, 1)}%</b></div>
        <div className="process-utilities">
          <IconButton label={renaming ? 'Cancel rename' : 'Rename process'} onClick={() => { setRenaming((value) => !value); setName(process.name); }}><PencilSimple size={15} /></IconButton>
          <IconButton label="Delete process" danger onClick={() => onDeleteProcess(process)}><Trash size={15} /></IconButton>
          <button className="expand-button" type="button" aria-label={isOpen ? 'Collapse process' : 'Expand process'} aria-expanded={isOpen} onClick={onToggle}><CaretDown size={18} /></button>
        </div>
      </div>
      {renaming && (
        <form className="rename-row" onSubmit={saveName}>
          <input aria-label="Process name" value={name} onChange={(event) => setName(event.target.value)} autoFocus />
          <GlassButton variant="primary" size="sm" type="submit" disabled={savingName}>{savingName ? 'Saving…' : 'Save name'}</GlassButton>
          <GlassButton size="sm" onClick={() => setRenaming(false)}>Cancel</GlassButton>
        </form>
      )}
      <div className="process-bottomline"><span>Process impact <b>{formatNumber(process.process_emission, 3)} kg CO₂-eq</b></span><span>Direct <b>{formatNumber(process.direct_emission, 3)}</b></span><span>Carried <b>{formatNumber(process.carried_emission, 3)}</b></span></div>
      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div className="process-expanded" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1, transition: { height: { duration: 0.32, ease: [0.22, 1, 0.36, 1] }, opacity: { duration: 0.22 } } }} exit={{ height: 0, opacity: 0, transition: { height: { duration: 0.24 }, opacity: { duration: 0.12 } } }}>
            <div className="flow-columns">
              <div className="flow-column">
                <div className="flow-column-head"><span className="flow-heading"><span className="flow-heading-dot input-dot" />Inputs</span><GlassButton size="sm" onClick={() => onAddFlow(process, 'input')}><Plus size={14} /> Add input</GlassButton></div>
                {inputs.length ? inputs.map((flow) => <FlowLine key={flow.id} flow={flow} onUpdate={onUpdateFlow} onDelete={onDeleteFlow} />) : <div className="flow-empty">No inputs added yet.</div>}
              </div>
              <div className="flow-column">
                <div className="flow-column-head"><span className="flow-heading"><span className="flow-heading-dot output-dot" />Outputs</span><GlassButton size="sm" onClick={() => onAddFlow(process, 'output')}><Plus size={14} /> Add output</GlassButton></div>
                {outputs.length ? outputs.map((flow) => <FlowLine key={flow.id} flow={flow} onUpdate={onUpdateFlow} onDelete={onDeleteFlow} canUnselectAllocation={includedOutputCount > 1} />) : <div className="flow-empty">No outputs added yet.</div>}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.article>
  );
}

function ProcessSection({ project, onRefresh, onAddFlow, onCreateProcess, onRename, onDeleteProcess, onUpdateFlow, onDeleteFlow, focusProcessId, onFocusProcessHandled }) {
  const processes = project.processes || [];
  const [activeId, setActiveId] = useState(() => processes[0]?.id ?? null);
  const [isExpanded, setIsExpanded] = useState(false);
  const previousProcessCount = useRef(processes.length);
  const processTabsTrackRef = useRef(null);
  const lastProcessTapRef = useRef(null);
  useEffect(() => {
    if (!processes.length) {
      setActiveId(null);
      if (focusProcessId) onFocusProcessHandled(focusProcessId);
      return;
    }
    const focusedProcess = processes.find((process) => process.id === focusProcessId);
    if (focusProcessId) {
      if (focusedProcess) {
        setActiveId(focusedProcess.id);
        setIsExpanded(false);
      }
      onFocusProcessHandled(focusProcessId);
    } else {
      if (processes.length > previousProcessCount.current) {
        setActiveId(processes[processes.length - 1].id);
        setIsExpanded(false);
      } else if (!processes.some((process) => process.id === activeId)) {
        setActiveId(processes[0].id);
      }
    }
    previousProcessCount.current = processes.length;
  }, [processes, focusProcessId, activeId, onFocusProcessHandled]);
  useEffect(() => {
    const track = processTabsTrackRef.current;
    const tab = track?.querySelector('.process-tab.active');
    if (!tab || !track) return;
    const trackBounds = track.getBoundingClientRect();
    const tabBounds = tab.getBoundingClientRect();
    const visibleLeft = trackBounds.left + track.clientLeft;
    const visibleRight = visibleLeft + track.clientWidth;
    if (tabBounds.left < visibleLeft) {
      track.scrollBy({ left: tabBounds.left - visibleLeft, behavior: 'smooth' });
    } else if (tabBounds.right > visibleRight) {
      track.scrollBy({ left: tabBounds.right - visibleRight, behavior: 'smooth' });
    }
  }, [activeId]);
  const activeProcess = processes.find((process) => process.id === activeId) || processes[0] || null;
  const selectProcess = (id) => {
    if (id === activeId && isExpanded) {
      setIsExpanded(false);
      lastProcessTapRef.current = null;
      return;
    }
    const now = performance.now();
    const lastTap = lastProcessTapRef.current;
    if (id === activeId && lastTap?.id === id && now - lastTap.time <= 450) {
      setIsExpanded(true);
      lastProcessTapRef.current = null;
      return;
    }
    if (id !== activeId) {
      setActiveId(id);
      setIsExpanded(false);
    }
    lastProcessTapRef.current = { id, time: now };
  };
  const dragRef = useRef(null);
  const frameRef = useRef(null);
  const suppressClickRef = useRef(false);
  const stopMomentum = () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  };
  const startDrag = (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    stopMomentum();
    const track = event.currentTarget;
    dragRef.current = {
      pointerId: event.pointerId,
      track,
      startX: event.clientX,
      lastX: event.clientX,
      lastTime: performance.now(),
      startScroll: track.scrollLeft,
      velocity: 0,
      moved: false,
      captured: false,
    };
  };
  const moveDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    if (Math.abs(dx) > 4) {
      drag.moved = true;
      drag.track.classList.add('is-dragging');
      if (!drag.captured) {
        drag.track.setPointerCapture(event.pointerId);
        drag.captured = true;
      }
    }
    if (!drag.moved) return;
    const now = performance.now();
    const elapsed = Math.max(1, now - drag.lastTime);
    drag.velocity = -(event.clientX - drag.lastX) / elapsed;
    drag.track.scrollLeft = drag.startScroll - dx;
    drag.lastX = event.clientX;
    drag.lastTime = now;
  };
  const endDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    drag.track.classList.remove('is-dragging');
    if (!drag.moved) return;
    suppressClickRef.current = true;
    window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    let velocity = drag.velocity;
    let previous = performance.now();
    const coast = (time) => {
      const elapsed = Math.min(32, time - previous);
      previous = time;
      drag.track.scrollLeft += velocity * elapsed;
      velocity *= Math.pow(0.94, elapsed / 16);
      if (Math.abs(velocity) > 0.015) frameRef.current = requestAnimationFrame(coast);
      else frameRef.current = null;
    };
    frameRef.current = requestAnimationFrame(coast);
  };
  useEffect(() => () => stopMomentum(), []);
  return (
    <section className="process-section" id="process-chain">
      <div className="stage-strip-heading"><span className="step-count">{processes.length} {processes.length === 1 ? 'STAGE' : 'STAGES'}</span><p>Double-click or double-tap a stage to open its inputs and outputs.</p></div>
      {processes.length ? (
        <>
          <div className="process-tabs-shell glass-panel" aria-label="Process stages">
            <div
              ref={processTabsTrackRef}
              className="process-tabs-track"
              onPointerDown={startDrag}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onClickCapture={(event) => {
                if (suppressClickRef.current) {
                  event.preventDefault();
                  event.stopPropagation();
                  suppressClickRef.current = false;
                }
              }}
            >
              {processes.map((process, index) => {
                const inputCount = process.flows.filter((flow) => flow.direction === 'input').length;
                const outputCount = process.flows.filter((flow) => flow.direction === 'output').length;
                const selected = process.id === activeProcess?.id;
                return (
                  <React.Fragment key={process.id}>
                    <motion.button layout className={`process-tab${selected ? ' active' : ''}${selected && isExpanded ? ' is-expanded' : ''}`} type="button" onClick={() => selectProcess(process.id)} aria-pressed={selected} aria-expanded={selected && isExpanded} aria-current={selected ? 'step' : undefined}>
                      <span className="process-tab-index">{String(index + 1).padStart(2, '0')}</span>
                      <span className="process-tab-copy"><strong>{process.name}</strong>
                        <AnimatePresence initial={false}>
                          {selected && isExpanded && <motion.small initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>{inputCount} input{inputCount === 1 ? '' : 's'} <i /> {outputCount} output{outputCount === 1 ? '' : 's'}</motion.small>}
                        </AnimatePresence>
                      </span>
                      <AnimatePresence initial={false}>
                        {selected && isExpanded && <motion.span className="process-tab-impact" initial={{ opacity: 0, width: 0 }} animate={{ opacity: 1, width: 'auto' }} exit={{ opacity: 0, width: 0 }}>{formatNumber(process.process_emission, 2)}<small>kg CO₂-eq</small></motion.span>}
                      </AnimatePresence>
                    </motion.button>
                    {index < processes.length - 1 && <span className="process-tab-connector" aria-hidden="true"><ArrowRight size={15} /></span>}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
          {activeProcess && isExpanded && (
            <div className="process-detail-stage">
              <div className="process-detail-label"><span>SELECTED STAGE</span><b>{String(processes.findIndex((item) => item.id === activeProcess.id) + 1).padStart(2, '0')} / {String(processes.length).padStart(2, '0')}</b></div>
              <ProcessCard
                process={activeProcess}
                index={processes.findIndex((item) => item.id === activeProcess.id)}
                project={project}
                onRefresh={onRefresh}
                onAddFlow={onAddFlow}
                onRename={onRename}
                onDeleteProcess={onDeleteProcess}
                onUpdateFlow={onUpdateFlow}
                onDeleteFlow={onDeleteFlow}
                isOpen={isExpanded}
                onToggle={() => setIsExpanded((value) => !value)}
              />
            </div>
          )}
        </>
      ) : (
        <EmptyInline title="Your process chain is empty" body="Start with the first operation in your product or treatment system. Add its inputs, outputs and emission factors." action={<GlassButton variant="primary" onClick={onCreateProcess}><Plus size={16} /> Create first process</GlassButton>} />
      )}
    </section>
  );
}

function ProcessBreakdown({ project, onPick }) {
  const processes = project?.processes || [];
  return (
    <section className="glass-panel breakdown-panel">
      <div className="breakdown-heading">
        <div><span className="eyebrow">STAGE BY STAGE</span><h2>Stage-by-stage emissions</h2></div>
        <span className="breakdown-stage-count"><Stack size={15} />{processes.length} stages</span>
      </div>
      <div className="breakdown-caption">
        <Info size={16} aria-hidden="true" />
        <p><strong>Direct</strong> adds new emissions; <strong>Carried</strong> tracks upstream emissions in inputs; <strong>Stage impact</strong> combines both. The study total sums direct emissions only.</p>
      </div>
      <div className="inventory-table-wrap">
        <table className="inventory-table breakdown-table">
          <thead><tr><th scope="col">Process</th><th scope="col">Direct added<small>kg CO₂-eq</small></th><th scope="col">Carried in<small>kg CO₂-eq</small></th><th scope="col">Stage impact<small>kg CO₂-eq</small></th><th scope="col">Share of direct total</th></tr></thead>
          <tbody>
            {processes.map((process, index) => (
              <tr key={process.id}>
                <td><button type="button" className="breakdown-link" aria-label={`Open ${process.name} in process chain`} onClick={() => onPick(process.id)}><span className="contribution-index">{String(index + 1).padStart(2, '0')}</span><span>{process.name}</span><ArrowRight className="breakdown-open-icon" size={14} aria-hidden="true" /></button></td>
                <td>{formatNumber(process.direct_emission, 3)}</td>
                <td>{formatNumber(process.carried_emission, 3)}</td>
                <td><strong>{formatNumber(process.process_emission, 3)}</strong></td>
                <td>{formatNumber(project.process_contribution_pct?.[process.id] || 0, 1)}%</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td><strong>Study total</strong><small>Direct emissions counted once</small></td><td><strong>{formatNumber(project.total_emission, 3)}</strong></td><td /><td /><td><strong>100%</strong></td></tr></tfoot>
        </table>
      </div>
    </section>
  );
}

function Overview({ project, stats, onPickProcess, onSetView, onCreateProject }) {
  const hasProject = Boolean(project);
  const hasProcesses = (project?.processes || []).length > 0;
  const top = stats.topProcess;
  return (
    <motion.div key="overview" className="page-content" variants={pageVariants} initial="initial" animate="animate" exit="exit">
      {hasProject && !hasProcesses && <EmptyInline title="Nothing to analyse yet" body="Build the process chain first. The analysis of its emissions appears here." action={<GlassButton variant="primary" onClick={() => onSetView('processes')}><FlowArrow size={16} /> Open process chain</GlassButton>} />}
      {hasProject && hasProcesses && (
        <>
          <div className="metrics-grid">
            <MetricCard icon={Leaf} label="Total footprint" value={formatCompact(project.total_emission)} unit="kg CO₂-eq" foot="Direct emissions, counted once" accent index={0} />
            <dl className="metric-support-grid" aria-label="Additional impact indicators">
              <div className="metric-support-item">
                <dt>Carbon intensity</dt>
                <dd>{stats.hasReference ? formatNumber(project.emission_per_reference_unit, 4) : '—'}<small>{stats.hasReference ? `kg CO₂-eq / ${project.reference_unit}` : 'Set a reference product'}</small></dd>
                <p>{stats.hasReference ? `Per ${formatNumber(project.reference_amount)} ${project.reference_unit} of main product` : 'Mark one output as the reference product'}</p>
              </div>
              <div className="metric-support-item">
                <dt>Process stages</dt>
                <dd>{stats.processes}<small>steps</small></dd>
                <p>{stats.flows} material and energy flows</p>
              </div>
              <div className="metric-support-item">
                <dt>Highest direct emissions</dt>
                <dd>{top ? formatCompact(top.direct_emission) : '—'}<small>kg CO₂-eq</small></dd>
                <p>{top ? top.name : 'No process yet'}</p>
              </div>
            </dl>
          </div>
          <ProcessChainPanel project={project} onPick={onPickProcess} />
          <div className="overview-grid">
            <div className="overview-main overview-analysis-stack">
              <ProcessEmissionsChart project={project} />
              <ProcessBreakdown project={project} onPick={onPickProcess} />
            </div>
            <aside className="overview-aside"><ContributionPanel project={project} onPick={onPickProcess} /></aside>
          </div>
        </>
      )}
      {!hasProject && <EmptyInline title="Create your first LCA study" body="Set up a project to start modelling a product system, treatment process or production route." action={onCreateProject && <GlassButton variant="primary" onClick={onCreateProject}><Plus size={16} /> New study</GlassButton>} />}
    </motion.div>
  );
}

function InventoryPage({ inventory, selectedItem, onAdd, onEdit, onDelete, onDeleteAll, onImport, busy, isAdmin, scope, onScopeChange }) {
  const pageSize = 100;
  const [query, setQuery] = useState(selectedItem?.activityName || selectedItem?.name || '');
  const [category, setCategory] = useState('all');
  const [zeroFactorOnly, setZeroFactorOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [pageInput, setPageInput] = useState(String(page + 1));
  const [importError, setImportError] = useState('');
  const [importing, setImporting] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const inputRef = useRef(null);
  useEffect(() => { if (selectedItem) setQuery(selectedItem.activityName || selectedItem.name); }, [selectedItem]);
  useEffect(() => { setPage(0); }, [query, category, zeroFactorOnly]);
  const categories = useMemo(() => ['all', ...new Set(inventory.map((item) => item.category || item.inventory_category || 'general').sort())], [inventory]);
  const filtered = useMemo(() => inventory.filter((item) => {
    const matchesQuery = `${item.name} ${item.activityName} ${item.referenceProductName} ${item.geography} ${item.category} ${item.method} ${item.indicator} ${item.source} ${item.unit}`.toLowerCase().includes(query.toLowerCase());
    const itemCategory = item.category || item.inventory_category || 'general';
    const needsReview = item.factor === 0 && item.inventory_category !== 'process output';
    return matchesQuery && (category === 'all' || itemCategory === category) && (!zeroFactorOnly || needsReview);
  }), [inventory, query, category, zeroFactorOnly]);
  const pageCount = Math.ceil(filtered.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, pageCount - 1));
  useEffect(() => { setPageInput(String(currentPage + 1)); }, [currentPage]);
  const visibleItems = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const firstVisible = filtered.length ? currentPage * pageSize + 1 : 0;
  const lastVisible = Math.min((currentPage + 1) * pageSize, filtered.length);
  const needsReview = inventory.filter((item) => item.factor === 0 && item.inventory_category !== 'process output').length;
  const deletableCount = inventory.filter((item) => item.inventory_category !== 'process output' && item.category !== 'process output').length;
  const goToPage = (event) => {
    event.preventDefault();
    const targetPage = Number(pageInput);
    if (Number.isInteger(targetPage) && targetPage >= 1 && targetPage <= pageCount) setPage(targetPage - 1);
  };
  const importFile = async (file) => {
    if (!file) return;
    setImportError('');
    setImporting(true);
    try { await onImport(file); }
    catch (error) { setImportError(error.message || 'The inventory file could not be imported.'); }
    finally {
      setImporting(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };
  const handleDrop = (event) => {
    event.preventDefault();
    void importFile(event.dataTransfer.files[0]);
  };
  const clearInventory = async () => {
    setDeletingAll(true);
    try { await onDeleteAll(); }
    finally { setDeletingAll(false); }
  };
  const downloadInventory = async () => {
    try { await exportInventory(inventory, `${scope}-emission-factor-inventory.xlsx`); }
    catch (error) { setImportError(error.message || 'The inventory export could not be created.'); }
  };
  return (
    <motion.div key="inventory" className="page-content inventory-page" variants={pageVariants} initial="initial" animate="animate" exit="exit">
      <div className="section-heading inventory-heading">
        <div><span className="eyebrow">{scope === 'main' ? 'MAIN REFERENCE DATASET' : 'PERSONAL REFERENCE DATASET'}</span><h2>Emission factor inventory</h2><p>{scope === 'main' ? 'Admin-managed main factors are read-only to workers outside process input selection.' : 'Manage the emission factors saved to your personal workspace.'}</p></div>
        <div className="section-heading-actions">
          {isAdmin && <div className="segmented-choice inventory-scope" role="group" aria-label="Inventory scope">
            <button type="button" className={scope === 'main' ? 'selected' : ''} onClick={() => onScopeChange('main')}>Main inventory</button>
            <button type="button" className={scope === 'personal' ? 'selected' : ''} onClick={() => onScopeChange('personal')}>Personal inventory</button>
          </div>}
          <GlassButton variant="primary" onClick={onAdd}><Plus size={16} /> Add factor</GlassButton>
        </div>
      </div>
      <div className="inventory-summary-grid">
        <div className="inventory-summary glass-panel"><span className="summary-mark"><Database size={18} /></span><strong>{inventory.length}</strong><span>Inventory entries</span></div>
        <div className="inventory-summary glass-panel"><span className="summary-mark"><Calculator size={18} /></span><strong>{inventory.filter((item) => item.inventory_category === 'process output').length}</strong><span>Calculated from processes</span></div>
        <button type="button" className={`inventory-summary inventory-summary-action glass-panel ${needsReview ? 'summary-review' : ''}`} aria-pressed={zeroFactorOnly} onClick={() => { setQuery(''); setCategory('all'); setZeroFactorOnly((active) => !active); }}>
          <span className="summary-mark"><WarningCircle size={18} /></span><strong>{needsReview}</strong><span>{zeroFactorOnly ? 'Showing zero-factor entries' : 'Zero-factor entries to review — click to view'}</span>
        </button>
      </div>
      <div className="inventory-import-row">
        <div className="inventory-import-drop" aria-busy={importing} onDragOver={(event) => event.preventDefault()} onDrop={handleDrop}>
          <div><strong>Import inventory</strong><span>{importing ? 'Reading and saving your workbook. Large files may take a little while; keep this page open.' : 'Drop an .xlsx, .xls or .csv file, or choose a file. Metadata rows are supported; multi-indicator sheets use GWP100 (preferring no-LT).'}</span></div>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" aria-label="Import emission-factor inventory" onChange={(event) => void importFile(event.target.files[0])} />
          <GlassButton onClick={() => inputRef.current?.click()} disabled={busy || importing}>{importing ? <CircleNotch className="spin" size={16} /> : null}{importing ? 'Importing…' : 'Choose file'}</GlassButton>
        </div>
        <div className="inventory-file-actions">
          <GlassButton onClick={downloadInventory} disabled={!inventory.length}>Export .xlsx</GlassButton>
          <GlassButton variant="danger" onClick={clearInventory} disabled={!deletableCount || busy || deletingAll} title={`Delete all ${scope === 'main' ? 'main' : 'personal'} inventory factors`}>
            {deletingAll ? <CircleNotch className="spin" size={15} /> : <Trash size={15} />} {deletingAll ? 'Deleting inventory…' : 'Delete inventory'}
          </GlassButton>
        </div>
        {importError && <div className="inline-error" role="alert">{importError}</div>}
      </div>
      <section className="glass-panel inventory-table-panel">
        <div className="inventory-tools">
          <div className="search-field"><MagnifyingGlass size={17} /><input placeholder="Search activities, products or metadata…" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search emission factors" /></div>
          <div className="category-filter"><SlidersHorizontal size={16} /><select value={category} onChange={(event) => setCategory(event.target.value)} aria-label="Filter by category">{categories.map((item) => <option key={item} value={item}>{item === 'all' ? 'All categories' : item}</option>)}</select><CaretDown size={14} /></div>
          <span className="result-count">{firstVisible}–{lastVisible} of {filtered.length} matching</span>
        </div>
        <div className="inventory-table-wrap">
          <table className="inventory-table">
            <thead><tr><th>Activity / reference product</th><th>Method</th><th>Category</th><th>Indicator</th><th>Geography</th><th>kg CO2-Eq</th><th>Source</th><th>Actions</th></tr></thead>
            <tbody>
            {visibleItems.map((item) => {
                const isAuto = item.inventory_category === 'process output';
                const needsAttention = item.factor === 0 && !isAuto;
                return (
                  <tr key={item.id}>
                    <td><div className="factor-name-cell"><span className="factor-kind-icon"><Package size={17} /></span><span><strong>{item.activityName || item.name}</strong><small>{item.referenceProductName || item.name} · {item.referenceProductAmount} {item.referenceProductUnit}</small>{item.activityUuidProductUuid && <small>{item.activityUuidProductUuid}</small>}</span></div></td>
                    <td><span className="source-cell" title={item.method}>{item.method || '—'}</span></td>
                    <td><span className="source-cell" title={item.category}>{item.category || item.inventory_category || '—'}</span></td>
                    <td><span className="source-cell" title={item.indicator}>{item.indicator || '—'}</span></td>
                    <td>{item.geography || '—'}</td>
                    <td><div className={`factor-number-cell ${needsAttention ? 'needs-attention' : ''}`}><strong>{formatNumber(item.kgCo2Eq, 5)}</strong><small>per {formatNumber(item.referenceProductAmount)} {item.referenceProductUnit}</small>{needsAttention && <span className="review-mini">Review</span>}</div></td>
                    <td><span className="source-cell" title={item.source}>{item.source || '—'}</span></td>
                    <td><div className="table-actions">{isAuto ? <span className="source-cell">Calculated</span> : <><IconButton label={`Edit ${item.name}`} onClick={() => onEdit(item)}><PencilSimple size={15} /></IconButton><IconButton label={`Delete ${item.name}`} danger onClick={() => onDelete(item)}><Trash size={15} /></IconButton></>}</div></td>
                  </tr>
                );
              })}
              {!filtered.length && <tr><td colSpan="8"><EmptyInline title="No factors match your filters" body="Try broader words or reset the filters." action={<GlassButton onClick={() => { setQuery(''); setCategory('all'); }}>Clear all filters</GlassButton>} /></td></tr>}
            </tbody>
          </table>
        </div>
        {pageCount > 1 && <div className="inventory-pagination" aria-label="Inventory pages">
          <GlassButton size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</GlassButton>
          <form className="inventory-page-jump" onSubmit={goToPage}>
            <label htmlFor="inventory-page-number">Page</label>
            <input id="inventory-page-number" type="number" min="1" max={pageCount} step="1" required value={pageInput} onChange={(event) => setPageInput(event.target.value)} aria-label={`Jump to page, 1 to ${pageCount}`} />
            <span>of {pageCount}</span>
            <GlassButton type="submit" size="sm">Go</GlassButton>
          </form>
          <GlassButton size="sm" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>Next</GlassButton>
        </div>}
      </section>
      <div className="inventory-footnote"><WarningCircle size={15} /> Emission factors are reference data, not stock: attaching one to a process never reduces or depletes its value. Validate geography and source before formal LCA reporting.</div>
    </motion.div>
  );
}

function ProjectEmptyState({ onCreate }) {
  return (
    <div className="empty-workspace glass-panel">
      <div className="empty-visual"><div className="empty-orbit" /><div className="empty-visual-core"><Leaf size={31} weight="fill" /></div></div>
      <span className="eyebrow">A CLEAN START</span><h2>Your next study starts with a system.</h2><p>Create a project, define its process chain, then attach the inventory data that gives every input its carbon footprint.</p>
      <GlassButton variant="primary" onClick={onCreate}><Plus size={17} /> Create a study <ArrowUpRight size={15} /></GlassButton>
    </div>
  );
}

function ProjectModal({ onClose, onCreate, busy }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) { setError('Enter a name for this study.'); return; }
    setError('');
    await onCreate({ name: name.trim(), description: description.trim() });
  };
  return (
    <Modal title="Create a new study" subtitle="Give your life cycle assessment a clear name and scope." onClose={onClose}>
      <form className="modal-form" onSubmit={submit}>
        <Field label="Study name" error={error}><input autoFocus value={name} onChange={(event) => { setName(event.target.value); setError(''); }} placeholder="e.g. Biomass to chemicals" maxLength={200} /></Field>
        <Field label="Description" hint="Optional. Add the product system or assessment boundary."><textarea rows="3" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="A short description of this assessment…" maxLength={2000} /></Field>
        <div className="modal-actions"><GlassButton onClick={onClose}>Cancel</GlassButton><GlassButton variant="primary" type="submit" disabled={busy}>{busy ? <CircleNotch className="spin" size={16} /> : <Plus size={16} />} Create study</GlassButton></div>
      </form>
    </Modal>
  );
}

function ProcessModal({ onClose, onCreate, busy }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim()) { setError('Enter a process name.'); return; }
    await onCreate(name.trim());
  };
  return (
    <Modal title="Add a process stage" subtitle="Add one operation in the order it occurs in your product system." onClose={onClose}>
      <form className="modal-form" onSubmit={submit}>
        <Field label="Process name" error={error}><input autoFocus value={name} onChange={(event) => { setName(event.target.value); setError(''); }} placeholder="e.g. Biomass drying" /></Field>
        <div className="modal-help"><FlowArrow size={16} /> New stages are added to the end of the current process chain.</div>
        <div className="modal-actions"><GlassButton onClick={onClose}>Cancel</GlassButton><GlassButton variant="primary" type="submit" disabled={busy}>{busy ? <CircleNotch className="spin" size={16} /> : <Plus size={16} />} Add process</GlassButton></div>
      </form>
    </Modal>
  );
}

function FlowModal({ process, direction, project, inventory, onClose, onAdd, busy }) {
  const [sourceMode, setSourceMode] = useState(direction === 'input' ? 'inventory' : 'new');
  const [inventoryId, setInventoryId] = useState('');
  const [sourceFlowId, setSourceFlowId] = useState('');
  const [newName, setNewName] = useState('');
  const [unit, setUnit] = useState('kg');
  const [method, setMethod] = useState('ReCiPe 2016 v1.03, midpoint (H) no LT');
  const [category, setCategory] = useState('climate change no LT');
  const [indicator, setIndicator] = useState('global warming potential (GWP100)');
  const [activityUuidProductUuid, setActivityUuidProductUuid] = useState('');
  const [activityName, setActivityName] = useState('');
  const [geography, setGeography] = useState('GLO');
  const [referenceProductName, setReferenceProductName] = useState('');
  const [referenceProductUnit, setReferenceProductUnit] = useState('kg');
  const [referenceProductAmount, setReferenceProductAmount] = useState('1');
  const [kgCo2Eq, setKgCo2Eq] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState(false);
  const [includeInMassAllocation, setIncludeInMassAllocation] = useState(true);
  const [error, setError] = useState('');
  const isInput = direction === 'input';
  const hasIncludedOutput = process.flows.some((flow) => (
    flow.direction === 'output'
    && !flow.is_burdened
    && flow.include_in_mass_allocation !== false
  ));
  const selectedItem = inventory.find((item) => String(item.id) === String(inventoryId));
  const availableSources = useMemo(() => {
    if (!isInput) return [];
    const already = new Set(process.flows.filter((flow) => flow.direction === 'input' && flow.source_flow_id).map((flow) => flow.source_flow_id));
    return project.processes.filter((step) => step.order_index < process.order_index).flatMap((step) => step.flows.filter((flow) => flow.direction === 'output' && !flow.is_burdened && !already.has(flow.id) && Number(flow.remaining) > 1e-9));
  }, [isInput, process, project]);
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    const payload = { direction };
    if (!isInput) payload.include_in_mass_allocation = includeInMassAllocation;
    if (sourceMode === 'chain' && isInput) {
      if (!sourceFlowId) { setError('Choose an output from an earlier process.'); return; }
      payload.source_flow_id = Number(sourceFlowId);
      if (amount.trim() !== '') {
        const parsed = Number(amount);
        if (!Number.isFinite(parsed) || parsed <= 0) { setError('Enter an amount greater than zero, or leave it blank to take the remainder.'); return; }
        payload.amount = parsed;
      }
    } else if (sourceMode === 'inventory') {
      if (!inventoryId) { setError('Choose an inventory factor.'); return; }
      payload.inventory_id = Number(inventoryId);
      if (amount.trim() === '') { setError(isInput ? 'Input amount is required.' : 'Enter the output amount.'); return; }
      const parsed = Number(amount);
      if (!Number.isFinite(parsed) || (isInput ? parsed < 0 : parsed <= 0)) { setError('Enter a valid amount.'); return; }
      payload.amount = parsed;
      if (!isInput && reference) payload.is_reference_product = true;
    } else {
      if (isInput) {
        const parsedReferenceAmount = Number(referenceProductAmount);
        const parsedFactor = Number(kgCo2Eq);
        if (!activityName.trim() || !referenceProductName.trim() || !referenceProductUnit.trim()) {
          setError('Complete the activity, reference product and unit fields.'); return;
        }
        if (!Number.isFinite(parsedReferenceAmount) || parsedReferenceAmount === 0) { setError('Reference product amount must be a non-zero number.'); return; }
        if (kgCo2Eq.trim() === '' || !Number.isFinite(parsedFactor)) { setError('Enter a valid kg CO2-Eq value.'); return; }
        if (amount.trim() === '') { setError('Input quantity is required.'); return; }
        const parsedAmount = Number(amount);
        if (!Number.isFinite(parsedAmount) || parsedAmount < 0) { setError('Enter a valid process input quantity.'); return; }
        payload.amount = parsedAmount;
        payload.new_inventory_item = {
          method: method.trim(),
          category: category.trim(),
          indicator: indicator.trim(),
          activityUuidProductUuid: activityUuidProductUuid.trim(),
          activityName: activityName.trim(),
          geography: geography.trim(),
          referenceProductName: referenceProductName.trim(),
          referenceProductUnit: referenceProductUnit.trim(),
          referenceProductAmount: parsedReferenceAmount,
          kgCo2Eq: parsedFactor,
        };
      } else {
        if (!newName.trim() || !unit.trim()) { setError('Enter an item name and unit.'); return; }
        payload.new_inventory_name = newName.trim();
        payload.unit = unit.trim();
        if (amount.trim() === '') { setError('Enter the output amount.'); return; }
        const parsedAmount = Number(amount);
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) { setError('Enter a valid amount.'); return; }
        payload.amount = parsedAmount;
      }
      if (!isInput && reference) payload.is_reference_product = true;
    }
    try { await onAdd(process.id, payload); }
    catch (err) { setError(err.message); }
  };
  return (
    <Modal title={`Add ${direction}`} subtitle={`${process.name} · ${isInput ? 'What enters this process?' : 'What leaves this process?'}`} onClose={onClose} wide>
      <form className="modal-form" onSubmit={submit}>
        {isInput && availableSources.length > 0 && (
          <div className="segmented-choice" role="group" aria-label="Input source type">
            <button type="button" className={sourceMode === 'inventory' ? 'selected' : ''} onClick={() => setSourceMode('inventory')}><Database size={15} /> From inventory</button>
            <button type="button" className={sourceMode === 'chain' ? 'selected' : ''} onClick={() => setSourceMode('chain')}><LinkSimple size={15} /> From earlier stage</button>
            <button type="button" className={sourceMode === 'new' ? 'selected' : ''} onClick={() => setSourceMode('new')}><Plus size={15} /> New item</button>
          </div>
        )}
        {isInput && availableSources.length === 0 && (
          <div className="segmented-choice single-choice">
            <button type="button" className={sourceMode === 'inventory' ? 'selected' : ''} onClick={() => setSourceMode('inventory')}><Database size={15} /> From inventory</button>
            <button type="button" className={sourceMode === 'new' ? 'selected' : ''} onClick={() => setSourceMode('new')}><Plus size={15} /> New item</button>
          </div>
        )}
        {isInput && sourceMode === 'inventory' && (
          <>
            <SearchSelect label="Search Main and Personal emission factors" items={inventory} value={inventoryId} onChange={setInventoryId} placeholder="Activity, product, geography or UUID" />
            {selectedItem && (
              <section className="selected-ef-card" aria-label="Selected emission-factor metadata">
                <div className="selected-ef-heading"><strong>{selectedItem.activityName || selectedItem.name}</strong><span>{selectedItem.inventory_source}</span></div>
                <dl>
                  <div><dt>Reference product</dt><dd>{selectedItem.referenceProductName || selectedItem.name}</dd></div>
                  <div><dt>Geography</dt><dd>{selectedItem.geography || '—'}</dd></div>
                  <div><dt>Reference unit / amount</dt><dd>{selectedItem.referenceProductAmount} {selectedItem.referenceProductUnit}</dd></div>
                  <div><dt>kg CO2-Eq</dt><dd>{formatNumber(selectedItem.kgCo2Eq, 7)}</dd></div>
                  <div><dt>Method</dt><dd>{selectedItem.method || '—'}</dd></div>
                  <div><dt>Category</dt><dd>{selectedItem.category || '—'}</dd></div>
                  <div><dt>Indicator</dt><dd>{selectedItem.indicator || '—'}</dd></div>
                  <div><dt>Activity UUID_Product UUID</dt><dd>{selectedItem.activityUuidProductUuid || '—'}</dd></div>
                </dl>
              </section>
            )}
          </>
        )}
        {sourceMode === 'chain' && isInput && (
          <Field label="Output from an earlier stage"><select autoFocus value={sourceFlowId} onChange={(event) => setSourceFlowId(event.target.value)}><option value="">Select an available output</option>{availableSources.map((source) => <option key={source.id} value={source.id}>{source.name} · {formatNumber(source.remaining)} {source.unit} remaining</option>)}</select><span className="field-hint">The source output's embodied emissions are carried into this process.</span></Field>
        )}
        {sourceMode === 'new' && isInput && (
          <>
            <div className="form-grid two-cols">
              <Field label="Activity Name"><input autoFocus value={activityName} onChange={(event) => setActivityName(event.target.value)} placeholder="Activity / process name" /></Field>
              <Field label="Reference Product Name"><input value={referenceProductName} onChange={(event) => setReferenceProductName(event.target.value)} placeholder="Reference product" /></Field>
              <Field label="Geography"><input value={geography} onChange={(event) => setGeography(event.target.value)} placeholder="GLO, IN…" /></Field>
              <Field label="Reference Product Unit"><input value={referenceProductUnit} onChange={(event) => { setReferenceProductUnit(event.target.value); setUnit(event.target.value); }} placeholder="kg" /></Field>
              <Field label="Reference Product Amount"><input type="number" step="any" value={referenceProductAmount} onChange={(event) => setReferenceProductAmount(event.target.value)} /></Field>
              <Field label="kg CO2-Eq" hint="Total impact for the reference product amount above."><input type="number" step="any" value={kgCo2Eq} onChange={(event) => setKgCo2Eq(event.target.value)} placeholder="2.1938711" /></Field>
              <Field label="Activity UUID_Product UUID" hint="Optional; a UUID is generated if left blank."><input value={activityUuidProductUuid} onChange={(event) => setActivityUuidProductUuid(event.target.value)} placeholder="Auto-generated" /></Field>
              <Field label="Method"><input value={method} onChange={(event) => setMethod(event.target.value)} /></Field>
              <Field label="Category"><input value={category} onChange={(event) => setCategory(event.target.value)} /></Field>
              <Field label="Indicator"><input value={indicator} onChange={(event) => setIndicator(event.target.value)} /></Field>
            </div>
            <div className="modal-help"><Database size={16} /> This complete factor is saved to your Personal Inventory for reuse.</div>
          </>
        )}
        {sourceMode === 'new' && !isInput && (
          <div className="form-grid two-cols">
            <Field label="Item name"><input autoFocus value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="e.g. Process water" /></Field>
            <Field label="Unit"><input value={unit} onChange={(event) => setUnit(event.target.value)} placeholder="kg, kWh, L…" /></Field>
          </div>
        )}
        {((sourceMode === 'inventory' && selectedItem) || sourceMode === 'new' || sourceMode === 'chain') && (
          <div className="form-grid two-cols">
          <Field label={`${sourceMode === 'chain' ? 'Amount to take' : 'Process input quantity'}${(sourceMode === 'inventory' && selectedItem) ? ` (${selectedItem.referenceProductUnit || selectedItem.unit})` : sourceMode === 'new' && isInput ? ` (${referenceProductUnit || 'unit'})` : sourceMode === 'new' && unit ? ` (${unit})` : ''}`} hint={sourceMode === 'chain' ? 'Leave blank to take the remaining available amount.' : 'Quantity of this factor entering this process; the factor is kg CO2-Eq / Reference Product Amount.'}>
            <input type="number" min={sourceMode === 'chain' ? '0.000001' : '0'} step="any" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder={sourceMode === 'chain' ? 'Auto / remaining' : 'e.g. 125'} required={!(sourceMode === 'chain' && isInput)} />
          </Field>
          {!isInput && (
            <div className="flow-option-stack">
              <label className="switch-row allocation-toggle">
                <input
                  type="checkbox"
                  checked={includeInMassAllocation}
                  disabled={!hasIncludedOutput || reference}
                  onChange={(event) => setIncludeInMassAllocation(event.target.checked)}
                />
                <span>
                  <strong>Include in mass allocation</strong>
                  <small>
                    {reference
                      ? 'The reference product must be included.'
                      : hasIncludedOutput
                        ? 'Included outputs share process emissions by mass.'
                        : 'At least one output must be included; this first output is required.'}
                  </small>
                </span>
              </label>
              <label className="switch-row allocation-toggle">
                <input
                  type="checkbox"
                  checked={reference}
                  disabled={!includeInMassAllocation}
                  onChange={(event) => setReference(event.target.checked)}
                />
                <span><strong>Reference product</strong><small>Use this output as the functional-unit reference.</small></span>
              </label>
            </div>
          )}
          </div>
        )}
        {error && <div className="form-alert" role="alert"><WarningCircle size={16} /> {error}</div>}
        <div className="modal-actions"><GlassButton onClick={onClose}>Cancel</GlassButton><GlassButton variant="primary" type="submit" disabled={busy}>{busy ? <CircleNotch className="spin" size={16} /> : <Plus size={16} />} Add {direction}</GlassButton></div>
      </form>
    </Modal>
  );
}

function InventoryModal({ item, onClose, onSave, busy }) {
  const [method, setMethod] = useState(item?.method || 'ReCiPe 2016 v1.03, midpoint (H) no LT');
  const [category, setCategory] = useState(item?.category || 'climate change no LT');
  const [indicator, setIndicator] = useState(item?.indicator || 'global warming potential (GWP100)');
  const [activityUuidProductUuid, setActivityUuidProductUuid] = useState(item?.activityUuidProductUuid || '');
  const [activityName, setActivityName] = useState(item?.activityName || item?.name || '');
  const [geography, setGeography] = useState(item?.geography || 'GLO');
  const [referenceProductName, setReferenceProductName] = useState(item?.referenceProductName || item?.name || '');
  const [unit, setUnit] = useState(item?.referenceProductUnit || item?.unit || 'kg');
  const [referenceProductAmount, setReferenceProductAmount] = useState(item ? String(item.referenceProductAmount || 1) : '1');
  const [kgCo2Eq, setKgCo2Eq] = useState(item ? String(item.kgCo2Eq ?? Number(item.factor || 0) * Number(item.referenceProductAmount || 1)) : '');
  const [source, setSource] = useState(item?.source || 'user-added');
  const [error, setError] = useState('');
  const isAuto = item?.inventory_category === 'process output';
  const submit = async (event) => {
    event.preventDefault();
    if (!activityName.trim() || !referenceProductName.trim() || !unit.trim() || kgCo2Eq.trim() === '') {
      setError('Complete the activity, reference product, unit and kg CO2-Eq fields.'); return;
    }
    const parsedAmount = Number(referenceProductAmount);
    const parsedKgCo2Eq = Number(kgCo2Eq);
    if (!Number.isFinite(parsedAmount) || parsedAmount === 0) { setError('Reference product amount must be a non-zero number.'); return; }
    if (!Number.isFinite(parsedKgCo2Eq)) { setError('Enter a valid kg CO2-Eq value.'); return; }
    try {
      await onSave({
        method: method.trim(),
        category: category.trim(),
        indicator: indicator.trim(),
        activityUuidProductUuid: activityUuidProductUuid.trim(),
        activityName: activityName.trim(),
        geography: geography.trim(),
        referenceProductName: referenceProductName.trim(),
        referenceProductUnit: unit.trim(),
        referenceProductAmount: parsedAmount,
        kgCo2Eq: parsedKgCo2Eq,
        name: referenceProductName.trim(),
        unit: unit.trim(),
        factor: parsedKgCo2Eq / parsedAmount,
        inventory_category: item?.inventory_category || 'custom',
        source: source.trim() || 'user-added',
      }, item?.id);
    } catch (err) { setError(err.message); }
  };
  return (
    <Modal title={item ? 'Edit emission factor' : 'Add emission factor'} subtitle="Capture the full LCA emission-factor record and reference-product basis." onClose={onClose} wide>
      <form className="modal-form" onSubmit={submit}>
        <div className="form-grid two-cols">
          <Field label="Activity Name"><input autoFocus value={activityName} onChange={(event) => setActivityName(event.target.value)} placeholder="Activity / process name" /></Field>
          <Field label="Reference Product Name"><input value={referenceProductName} onChange={(event) => setReferenceProductName(event.target.value)} placeholder="Reference product" /></Field>
          <Field label="Geography"><input value={geography} onChange={(event) => setGeography(event.target.value)} placeholder="GLO, IN…" /></Field>
          <Field label="Reference Product Unit"><input value={unit} onChange={(event) => setUnit(event.target.value)} disabled={isAuto} placeholder="kg" /></Field>
          <Field label="Reference Product Amount"><input type="number" step="any" value={referenceProductAmount} onChange={(event) => setReferenceProductAmount(event.target.value)} disabled={isAuto} /></Field>
          <Field label="kg CO2-Eq" hint="Total for the reference product amount above."><input type="number" step="any" value={kgCo2Eq} onChange={(event) => setKgCo2Eq(event.target.value)} disabled={isAuto} placeholder="2.1938711" /></Field>
          <Field label="Activity UUID_Product UUID" hint="Optional; generated automatically if blank."><input value={activityUuidProductUuid} onChange={(event) => setActivityUuidProductUuid(event.target.value)} placeholder="Auto-generated" /></Field>
          <Field label="Method"><input value={method} onChange={(event) => setMethod(event.target.value)} /></Field>
          <Field label="Category"><input value={category} onChange={(event) => setCategory(event.target.value)} /></Field>
          <Field label="Indicator"><input value={indicator} onChange={(event) => setIndicator(event.target.value)} /></Field>
        </div>
        <div className="form-grid two-cols">
          <Field label="Source / citation"><input value={source} onChange={(event) => setSource(event.target.value)} placeholder="Dataset, paper or database" /></Field>
        </div>
        {isAuto && <div className="modal-help"><Calculator size={16} /> This factor is calculated from the process that produces the item. Its reference unit and value are read-only.</div>}
        {error && <div className="form-alert" role="alert"><WarningCircle size={16} /> {error}</div>}
        <div className="modal-actions"><GlassButton onClick={onClose}>Cancel</GlassButton><GlassButton variant="primary" type="submit" disabled={busy}>{busy ? <CircleNotch className="spin" size={16} /> : <Check size={16} />} Save factor</GlassButton></div>
      </form>
    </Modal>
  );
}

function PasswordSettingsModal({ onClose, onSubmit, onDeleteWorker, role, username, busy }) {
  const [mode, setMode] = useState('self');
  const [targetEmail, setTargetEmail] = useState('');
  const [workers, setWorkers] = useState([]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const resettingWorker = role === 'admin' && mode === 'worker';
  const managingWorkers = role === 'admin' && mode === 'manage';
  const existingWorker = resettingWorker && workers.some((worker) =>
    String(worker.email || worker.username).toLowerCase() === targetEmail.trim().toLowerCase()
  );
  useEffect(() => {
    if (role === 'admin') api('/auth/workers').then(setWorkers).catch((loadError) => setError(loadError.message || 'Could not load worker accounts.'));
  }, [role]);
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (!existingWorker && (newPassword.length < 12 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword))) {
      setError('Use at least 12 characters, including a letter and a number.');
      return;
    }
    if (!existingWorker && newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }
    if (resettingWorker && (!targetEmail.trim() || !targetEmail.includes('@'))) {
      setError('Enter the worker email address.');
      return;
    }
    try {
      const result = await onSubmit({
        current_password: currentPassword,
        new_password: existingWorker ? '' : newPassword,
        confirm_password: existingWorker ? '' : confirmPassword,
        ...(resettingWorker ? {
          target_username: targetEmail.trim().toLowerCase(),
          target_email: targetEmail.trim().toLowerCase(),
        } : {}),
      });
      if (resettingWorker && result) {
        setWorkers((existing) => [...existing.filter((worker) => worker.username !== result.username), {
          username: result.username, email: result.email || targetEmail.trim().toLowerCase(),
        }].sort((left, right) => left.username.localeCompare(right.username)));
      }
    } catch (submitError) {
      setError(submitError.message || 'Password could not be changed.');
    }
  };
  const removeWorker = async (workerUsername) => {
    setError('');
    try {
      const result = await onDeleteWorker(workerUsername);
      if (result) setWorkers((existing) => existing.filter((worker) => worker.username !== workerUsername));
    } catch (deleteError) {
      setError(deleteError.message || 'Worker account could not be deactivated.');
    }
  };
  return (
    <Modal title="Account settings" subtitle={`Signed in as ${username} · ${role}`} onClose={onClose}>
      <div className="modal-form">
        {role === 'admin' && (
          <div className="segmented-choice account-mode" role="group" aria-label="Password action">
            <button type="button" className={mode === 'self' ? 'selected' : ''} onClick={() => { setMode('self'); setError(''); }}>Change my password</button>
            <button type="button" className={mode === 'worker' ? 'selected' : ''} onClick={() => { setMode('worker'); setError(''); }}>Set a worker password</button>
            <button type="button" className={mode === 'manage' ? 'selected' : ''} onClick={() => { setMode('manage'); setError(''); }}>Manage users</button>
          </div>
        )}
        {managingWorkers ? (
          <section className="worker-account-list" aria-label="Worker accounts">
            <p>Deactivate worker access here. Their studies will be transferred to your administrator account; their Firebase Authentication identity remains until removed in Firebase Console.</p>
            {workers.length ? workers.map((worker) => (
              <div className="worker-account-row" key={worker.username}>
                <span>{worker.username}</span>
                <IconButton danger label={`Deactivate ${worker.username}`} disabled={busy} onClick={() => removeWorker(worker.username)}><Trash size={16} /></IconButton>
              </div>
            )) : <p className="worker-account-empty">No worker accounts have been created.</p>}
            {error && <div className="form-alert" role="alert"><WarningCircle size={16} /> {error}</div>}
            <div className="modal-actions"><GlassButton onClick={onClose}>Close</GlassButton></div>
          </section>
        ) : (
          <form className="modal-form" onSubmit={submit}>
            {resettingWorker && <Field label="Worker email address" hint="Existing email: send a password-reset link. New email: create a worker account."><input autoFocus type="email" autoComplete="off" list="worker-accounts" value={targetEmail} onChange={(event) => setTargetEmail(event.target.value)} maxLength={254} placeholder="worker@organisation.org" /><datalist id="worker-accounts">{workers.map((worker) => <option key={worker.email || worker.username} value={worker.email || worker.username} />)}</datalist></Field>}
            <Field label={resettingWorker ? 'Your administrator password' : 'Old password'}>
              <input autoFocus={!resettingWorker} type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
            </Field>
            {existingWorker ? (
              <div className="modal-help"><Check size={16} /> This worker already exists. Submitting sends a password-reset email; no new password is needed here.</div>
            ) : (
              <>
                <Field label={resettingWorker ? 'Initial worker password' : 'New password'} hint="At least 12 characters, including a letter and a number.">
                  <input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} minLength={12} required />
                </Field>
                <Field label={resettingWorker ? 'Confirm initial worker password' : 'Confirm new password'}>
                  <input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={12} required />
                </Field>
              </>
            )}
            {error && <div className="form-alert" role="alert"><WarningCircle size={16} /> {error}</div>}
            <div className="modal-actions"><GlassButton onClick={onClose}>Cancel</GlassButton><GlassButton variant="primary" type="submit" disabled={busy}>{busy ? <CircleNotch className="spin" size={16} /> : <Key size={16} />} {resettingWorker ? 'Save worker password' : 'Update password'}</GlassButton></div>
          </form>
        )}
      </div>
    </Modal>
  );
}

function SearchOverlay({ onClose, inventory, project, onPickInventory, onPickProcess, canSearchInventory }) {
  const [query, setQuery] = useState('');
  const inputRef = useRef(null);
  const boxRef = useRef(null);
  useFocusTrap(boxRef);
  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const needle = query.toLowerCase().trim();
  const factors = canSearchInventory ? inventory.filter((item) => !needle || `${item.name} ${item.unit} ${item.category}`.toLowerCase().includes(needle)).slice(0, 5) : [];
  const processes = (project?.processes || []).filter((item) => !needle || item.name.toLowerCase().includes(needle)).slice(0, 5);
  return (
    <motion.div className="search-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <motion.div ref={boxRef} role="dialog" aria-modal="true" aria-label="Search" className="search-modal glass-panel" initial={{ opacity: 0, y: -18, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }}>
        <div className="search-modal-input"><MagnifyingGlass size={20} /><input ref={inputRef} aria-label="Search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={canSearchInventory ? 'Search processes and inventory…' : 'Search process stages…'} /><kbd>ESC</kbd></div>
        <div className="search-results">
          <span className="eyebrow">PROCESS STAGES</span>
          {processes.map((item) => <button key={`p-${item.id}`} type="button" className="search-result" onClick={() => { onPickProcess(item.id); onClose(); }}><span className="search-result-icon"><FlowArrow size={16} /></span><span><strong>{item.name}</strong><small>Process stage</small></span><ArrowUpRight size={15} /></button>)}
          {canSearchInventory && <span className="eyebrow result-section-label">EMISSION FACTORS</span>}
          {factors.map((item) => <button key={`i-${item.id}`} type="button" className="search-result" onClick={() => { onPickInventory(item); onClose(); }}><span className="search-result-icon"><Database size={16} /></span><span><strong>{item.name}</strong><small>{formatNumber(item.factor, 5)} {item.factor_unit}</small></span><ArrowUpRight size={15} /></button>)}
          {!processes.length && !factors.length && <div className="search-no-results">No matching process found.</div>}
        </div>
      </motion.div>
    </motion.div>
  );
}

function BackToTopButton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const updateVisibility = () => {
      const shouldShow = window.scrollY > 400;
      setVisible((current) => current === shouldShow ? current : shouldShow);
    };
    updateVisibility();
    window.addEventListener('scroll', updateVisibility, { passive: true });
    return () => window.removeEventListener('scroll', updateVisibility);
  }, []);

  if (!visible) return null;
  return (
    <button
      className="back-to-top"
      type="button"
      aria-label="Back to top"
      onClick={() => window.scrollTo({
        top: 0,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      })}
    >
      <ArrowUp size={18} aria-hidden="true" />
      <span>Back to top</span>
    </button>
  );
}

function App() {
  const { toast, push, dismiss } = useToast();
  const [theme, setTheme] = useState(() => localStorage.getItem('carbon-lca:theme') === 'light' ? 'light' : 'dark');
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [view, setView] = useState('processes');
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState(() => Number(localStorage.getItem('carbon-lca:project')) || null);
  const [project, setProject] = useState(null);
  const [inventory, setInventory] = useState([]);
  const [inventoryScope, setInventoryScope] = useState('main');
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [focusProcessId, setFocusProcessId] = useState(null);
  const clearFocusProcess = useCallback((id) => {
    setFocusProcessId((current) => current === id ? null : current);
  }, []);
  const [selectedFactor, setSelectedFactor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const isAdmin = user?.role === 'admin';
  const askConfirm = useCallback((options) => new Promise((resolve) => setConfirmState({ ...options, resolve })), []);
  const settleConfirm = (answer) => { confirmState?.resolve(answer); setConfirmState(null); };

  useEffect(() => {
    api('/auth/me')
      .then(setUser)
      .catch((error) => {
        if (error.status === 404) setAuthError(staleApiMessage);
        else if (error.status !== 401) setAuthError(error.message || 'Could not connect to the workspace.');
      })
      .finally(() => setAuthLoading(false));
  }, []);

  const loadProjects = useCallback(async () => {
    const rows = await api('/projects');
    setProjects(rows);
    const saved = Number(localStorage.getItem('carbon-lca:project')) || null;
    const active = rows.some((item) => item.id === projectId) ? projectId : (rows.some((item) => item.id === saved) ? saved : (rows[0]?.id || null));
    if (active !== projectId) setProjectId(active);
    return active;
  }, [projectId]);

  const loadInventory = useCallback(async () => {
    const path = isAdmin && inventoryScope === 'main' ? '/inventory' : '/personal-inventory';
    const rows = await api(path);
    setInventory(rows);
    return rows;
  }, [isAdmin, inventoryScope]);

  const loadProject = useCallback(async (id = projectId) => {
    if (!id) { setProject(null); return null; }
    const row = await api(`/projects/${id}`);
    setProject(row);
    return row;
  }, [projectId]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rows] = await Promise.all([
        loadProjects(),
        loadInventory(),
      ]);
      const activeId = rows ?? projectId;
      if (activeId) await loadProject(activeId);
    } catch (error) {
      if (error.status === 401) {
        setUser(null);
        setProjects([]);
        setProject(null);
        setInventory([]);
      }
      push('We couldn’t load your workspace. Check your connection, then reload the page.', 'error');
    } finally {
      setLoading(false);
    }
  }, [loadProjects, loadInventory, loadProject, projectId, push]);

  useEffect(() => { if (user) refreshAll(); }, [user, refreshAll]);
  useEffect(() => {
    localStorage.setItem('carbon-lca:theme', theme);
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    if (!user) return;
    if (projectId) {
      localStorage.setItem('carbon-lca:project', String(projectId));
      loadProject(projectId).catch((error) => push(error.message, 'error'));
    } else {
      localStorage.removeItem('carbon-lca:project');
      setProject(null);
    }
  }, [projectId, user, loadProject, push]);
  useEffect(() => {
    const onKey = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const transact = useCallback(async (operation, successMessage, refresh = true) => {
    setBusy(true);
    try {
      const result = await operation();
      if (refresh) await Promise.all([loadProject(), loadInventory()]);
      if (successMessage) push(successMessage);
      return result;
    } catch (error) {
      const quotaExceeded = error.code === 'resource-exhausted' || /quota exceeded/i.test(error.message || '');
      const message = quotaExceeded
        ? 'Firestore rejected the operation because a project quota is exhausted. A bulk delete may have completed some batches; check Firebase usage/billing, then refresh and retry when quota is available.'
        : error.message ? `We couldn’t save that. ${error.message}` : 'We couldn’t save your change. Check your connection and try again.';
      push(message, 'error');
      throw error;
    } finally {
      setBusy(false);
    }
  }, [loadProject, loadInventory, push]);

  const login = async (email, password, role) => {
    let session;
    try {
      session = await api('/auth/login', json('POST', { email, password, role }));
    } catch (error) {
      if (error.status === 404) throw new Error(staleApiMessage);
      throw error;
    }
    setAuthError('');
    setLoading(true);
    setProjectId(null);
    setFocusProcessId(null);
    localStorage.removeItem('carbon-lca:project');
    setView('processes');
    setUser(session);
  };

  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (error) {
      push(error.message || 'Could not sign out cleanly.', 'error');
    } finally {
      setUser(null);
      setProjects([]);
      setProject(null);
      setInventory([]);
      setSelectedFactor(null);
      setModal(null);
      setSearchOpen(false);
      setProjectId(null);
      localStorage.removeItem('carbon-lca:project');
      setView('processes');
    }
  };

  const navigateView = (nextView) => {
    setView(nextView);
  };

  const changeInventoryScope = (scope) => {
    if (!isAdmin && scope !== 'personal') return;
    setInventoryScope(scope);
  };

  const createProject = async (payload) => {
    await transact(() => api('/projects', json('POST', payload)), 'Study created.', false);
    const next = await api('/projects');
    setProjects(next);
    const created = next.find((item) => item.name === payload.name) || next[0];
    setProjectId(created?.id || null);
    setProject(null);
    setModal(null);
    setView('processes');
  };

  const deleteProject = async () => {
    if (!project) return;
    const ok = await askConfirm({ title: `Delete “${project.name}”?`, body: 'This removes the study with all its processes, inputs and outputs. You can’t undo this.', confirmLabel: 'Delete study' });
    if (!ok) return;
    await transact(() => api(`/projects/${project.id}`, { method: 'DELETE' }), 'Study deleted.', false);
    const next = await api('/projects');
    setProjects(next);
    setProjectId(next[0]?.id || null);
    setProject(null);
  };

  const createProcess = async (name) => {
    await transact(() => api(`/projects/${projectId}/processes`, json('POST', { name })), 'Process added.');
    setModal(null);
  };

  const renameProcess = async (id, name) => {
    await transact(() => api(`/processes/${id}`, json('PUT', { name })), 'Process renamed.');
  };

  const deleteProcess = async (process) => {
    const dependents = project.processes.slice(process.order_index).flatMap((item) => item.flows).filter((flow) => flow.source_flow_id && process.flows.some((source) => source.id === flow.source_flow_id)).length;
    const body = dependents ? `This also removes ${dependents} linked input${dependents === 1 ? '' : 's'} in later stages.` : 'Its inputs and outputs are removed too.';
    if (!(await askConfirm({ title: `Delete process “${process.name}”?`, body, confirmLabel: 'Delete process' }))) return;
    await transact(() => api(`/processes/${process.id}`, { method: 'DELETE' }), 'Process removed.');
  };

  const addFlow = async (processId, payload) => {
    await transact(() => api(`/processes/${processId}/flows`, json('POST', payload)), `${payload.direction === 'input' ? 'Input' : 'Output'} added.`);
    setModal(null);
  };

  const openFlow = async (process, direction) => {
    try {
      const factors = direction === 'input' ? await api('/process-inventory') : [];
      setModal({ type: 'flow', process, direction, inventory: factors });
    } catch (error) {
      push(`Could not load emission factors for this process: ${error.message}`, 'error');
    }
  };

  const updateFlow = async (id, payload) => transact(() => api(`/flows/${id}`, json('PUT', payload)), 'Flow updated.');

  const deleteFlow = async (flow) => {
    const dependent = flow.direction === 'output' && project.processes.flatMap((item) => item.flows).filter((row) => row.source_flow_id === flow.id).length;
    const body = dependent ? `This output feeds ${dependent} input${dependent === 1 ? '' : 's'} in later stages. Those links are removed too.` : 'It is removed from this process.';
    if (!(await askConfirm({ title: `Remove “${flow.name}”?`, body, confirmLabel: `Remove ${flow.direction}` }))) return;
    await transact(() => api(`/flows/${flow.id}`, { method: 'DELETE' }), 'Flow removed.');
  };

  const saveInventory = async (payload, id) => {
    const path = isAdmin && inventoryScope === 'main' ? '/inventory' : '/personal-inventory';
    await transact(() => api(id ? `${path}/${id}` : path, json(id ? 'PUT' : 'POST', payload)), id ? 'Emission factor updated.' : 'Emission factor added.', false);
    await Promise.all([loadInventory(), loadProject()]);
    setModal(null);
  };

  const deleteInventory = async (item) => {
    const force = await askConfirm({ title: `Delete “${item.name}”?`, body: 'If a process still uses it, those flows lose this emission factor.', confirmLabel: 'Delete factor' });
    if (!force) return;
    const path = isAdmin && inventoryScope === 'main' ? '/inventory' : '/personal-inventory';
    await transact(() => api(`${path}/${item.id}?force=true`, { method: 'DELETE' }), 'Emission factor deleted.');
  };

  const deleteAllInventory = async () => {
    const deletableCount = inventory.filter((item) => item.inventory_category !== 'process output' && item.category !== 'process output').length;
    if (!deletableCount) return;
    const inventoryName = isAdmin && inventoryScope === 'main' ? 'Main' : 'Personal';
    const confirmed = await askConfirm({
      title: `Delete all ${inventoryName.toLowerCase()} inventory factors?`,
      body: `This permanently deletes ${deletableCount} factor${deletableCount === 1 ? '' : 's'} from the ${inventoryName} Inventory and detaches them from any process inputs that use them. Calculated process outputs are retained.`,
      confirmLabel: 'Delete all factors',
    });
    if (!confirmed) return;
    const path = isAdmin && inventoryScope === 'main' ? '/inventory' : '/personal-inventory';
    try {
      await transact(() => api(`${path}?all=true`, { method: 'DELETE' }), `${inventoryName} Inventory cleared.`);
    } catch {
      try { await loadInventory(); }
      catch (error) { push(`Could not refresh inventory after the delete stopped. ${error.message}`, 'error'); }
    }
  };

  const importInventory = async (file) => {
    const path = isAdmin && inventoryScope === 'main' ? '/inventory' : '/personal-inventory';
    setBusy(true);
    let importRequested = false;
    try {
      const records = await parseEmissionFactorFile(file);
      importRequested = true;
      const result = await api(`${path}/import`, json('POST', {
        records: records.map(importedFactorPayload),
      }));
      await loadInventory();
      const duplicateMessage = result.duplicates
        ? ` ${result.duplicates} duplicate row${result.duplicates === 1 ? ' was' : 's were'} skipped.`
        : '';
      push(`${result.imported} emission factor${result.imported === 1 ? '' : 's'} imported.${duplicateMessage}`);
    } catch (error) {
      if (importRequested) await loadInventory();
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const calculate = async () => {
    if (!projectId) return;
    await transact(() => api(`/projects/${projectId}/calculate`, { method: 'POST' }), 'Impact calculations updated.');
  };

  const updatePassword = async (payload) => {
    setBusy(true);
    try {
      const result = await api('/auth/password', json('POST', payload));
      push(payload.target_email
        ? (result.created ? 'Worker account created.' : 'Password-reset email sent to the worker.')
        : 'Your password was updated.');
      setModal(null);
      return result;
    } catch (error) {
      push(error.message || 'Password could not be changed.', 'error');
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const deleteWorkerAccount = async (username) => {
    const confirmed = await askConfirm({
      title: `Delete worker “${username}”?`,
      body: 'This permanently removes the account. Any studies owned by this user will be transferred to your administrator account so their work is preserved.',
      confirmLabel: 'Delete worker',
    });
    if (!confirmed) return null;
    setBusy(true);
    try {
      const result = await api(`/auth/workers/${encodeURIComponent(username)}`, { method: 'DELETE' });
      if (result.transferred_projects) {
        try {
          await loadProjects();
        } catch (error) {
          push(`Worker account deleted, but transferred studies could not be refreshed: ${error.message}`, 'error');
          return result;
        }
        push(`Worker account “${username}” deactivated; ${result.transferred_projects} ${result.transferred_projects === 1 ? 'study' : 'studies'} transferred to you.`);
      } else {
        push(`Worker account “${username}” deactivated.`);
      }
      return result;
    } catch (error) {
      push(error.message || 'Worker account could not be deleted.', 'error');
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const stats = useMemo(() => getProjectStats(project, inventory), [project, inventory]);

  if (authLoading) return <LoadingSurface />;
  if (!user) return <LoginPage onLogin={login} theme={theme} onToggleTheme={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')} authError={authError} />;
  if (loading) return <LoadingSurface />;
  return (
    <div className={`app-shell theme-${theme}`} data-theme={theme} id="top">
      <div className="scene-backdrop" aria-hidden="true" />
      <a className="skip-link" href="#main">Skip to main content</a>
      <div className="app-content">
        <TopBar view={view} setView={navigateView} onSearch={() => setSearchOpen(true)} theme={theme} onToggleTheme={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')} role={user.role} onLogout={logout} onAccount={() => setModal({ type: 'password' })} />
        <main className="workspace-main" id="main" tabIndex={-1}>
          <WelcomeHeader project={project} projects={projects} projectId={projectId} onSelectProject={setProjectId} onCreate={() => setModal({ type: 'project' })} onDelete={deleteProject} canManageStudies />
          {view === 'inventory' ? (
            <InventoryPage key={`inventory-${inventoryScope}`} inventory={inventory} selectedItem={selectedFactor} onAdd={() => setModal({ type: 'inventory', item: null })} onEdit={(item) => setModal({ type: 'inventory', item })} onDelete={deleteInventory} onDeleteAll={deleteAllInventory} onImport={importInventory} busy={busy} isAdmin={isAdmin} scope={isAdmin ? inventoryScope : 'personal'} onScopeChange={changeInventoryScope} />
          ) : !projects.length ? (
            <ProjectEmptyState onCreate={() => setModal({ type: 'project' })} />
          ) : !project ? (
            <div className="loading-project glass-panel"><CircleNotch className="spin" size={22} /> Loading selected study…</div>
          ) : (
            <AnimatePresence mode="wait">
              {view === 'overview' && (
                <Overview
                  key="overview"
                  project={project}
                  stats={stats}
                  onPickProcess={(id) => { setFocusProcessId(id); setView('processes'); }}
                  onSetView={navigateView}
                  onCreateProject={() => setModal({ type: 'project' })}
                />
              )}
              {view === 'processes' && (
                <motion.div key="processes" className="page-content" variants={pageVariants} initial="initial" animate="animate" exit="exit">
                  <div className="process-page-toolbar">
                    <div>
                      <div className="process-heading-title"><h2>Process chain</h2><CalculationInfo /></div>
                    </div>
                    <div className="section-heading-actions">
                      <GlassButton onClick={() => { void exportProcess(project, `${project.name || 'process'}-emissions.xlsx`).catch((error) => push(`Could not export process: ${error.message}`, 'error')); }}>Export process .xlsx</GlassButton>
                      <GlassButton variant="primary" onClick={() => setModal({ type: 'process' })}><Plus size={16} /> Add process</GlassButton>
                    </div>
                  </div>
                  <div className="process-page-summary glass-panel">
                    <dl className="summary-metrics" aria-label="Study summary">
                      <div className="summary-metric summary-metric-impact">
                        <dt>Total emissions</dt>
                        <dd>{formatNumber(project.total_emission, 3)} <small>kg CO₂-eq</small></dd>
                      </div>
                      <div className="summary-metric summary-metric-secondary">
                        <dt>Process stages</dt>
                        <dd>{project.processes.length}</dd>
                      </div>
                      <div className="summary-metric summary-metric-secondary">
                        <dt>Material and energy flows</dt>
                        <dd>{stats.flows}</dd>
                      </div>
                    </dl>
                    <GlassButton variant="primary" onClick={calculate} disabled={busy} aria-busy={busy}>
                      {busy ? <CircleNotch className="spin" size={16} /> : <Calculator size={16} />} Recalculate
                    </GlassButton>
                  </div>
                  <ProcessSection project={project} onRefresh={loadProject} onAddFlow={openFlow} onCreateProcess={() => setModal({ type: 'process' })} onRename={renameProcess} onDeleteProcess={deleteProcess} onUpdateFlow={updateFlow} onDeleteFlow={deleteFlow} focusProcessId={focusProcessId} onFocusProcessHandled={clearFocusProcess} />
                </motion.div>
              )}
            </AnimatePresence>
          )}
          <footer className="workspace-footer"><span><span className="footer-live-dot" /> Local LCA workspace</span><span>CSIR–IIP · Carbon LCA <b>kg CO₂-eq</b></span></footer>
        </main>
      </div>
      <AnimatePresence>
        {modal?.type === 'project' && <ProjectModal onClose={() => setModal(null)} onCreate={createProject} busy={busy} />}
        {modal?.type === 'process' && <ProcessModal onClose={() => setModal(null)} onCreate={createProcess} busy={busy} />}
        {modal?.type === 'flow' && project && <FlowModal process={modal.process} direction={modal.direction} project={project} inventory={modal.inventory || []} onClose={() => setModal(null)} onAdd={addFlow} busy={busy} />}
        {modal?.type === 'inventory' && <InventoryModal item={modal.item} onClose={() => setModal(null)} onSave={saveInventory} busy={busy} />}
        {modal?.type === 'password' && <PasswordSettingsModal role={user.role} username={user.username} onClose={() => setModal(null)} onSubmit={updatePassword} onDeleteWorker={deleteWorkerAccount} busy={busy} />}
        {confirmState && <ConfirmModal title={confirmState.title} body={confirmState.body} confirmLabel={confirmState.confirmLabel} onConfirm={() => settleConfirm(true)} onCancel={() => settleConfirm(false)} />}
        {searchOpen && <SearchOverlay inventory={inventory} project={project} onClose={() => setSearchOpen(false)} onPickInventory={(item) => { setSelectedFactor(item); navigateView('inventory'); }} onPickProcess={(id) => { setFocusProcessId(id); navigateView('processes'); }} canSearchInventory={isAdmin} />}
      </AnimatePresence>
      <AnimatePresence><Toast toast={toast} onClose={dismiss} /></AnimatePresence>
      <BackToTopButton />
    </div>
  );
}

export default App;