import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, updatePassword,
  EmailAuthProvider, reauthenticateWithCredential,
  createUserWithEmailAndPassword, deleteUser, sendPasswordResetEmail,
} from 'firebase/auth';
import {
  getFirestore, collection, doc, getDoc, getDocs, query, where,
  setDoc, updateDoc, deleteDoc, writeBatch, runTransaction,
} from 'firebase/firestore';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const configured = Object.values(config).every((value) => typeof value === 'string' && value.trim());
const app = configured ? (getApps().find((item) => item.name === '[DEFAULT]') || initializeApp(config)) : null;
export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;
// A secondary Auth instance allows an administrator to create a worker account
// without replacing the administrator's currently signed-in session.
const secondaryApp = app
  ? (getApps().find((item) => item.name === 'CarbonLCAWorkerProvisioning') || initializeApp(config, 'CarbonLCAWorkerProvisioning'))
  : null;
const secondaryAuth = secondaryApp ? getAuth(secondaryApp) : null;

import {
  AUTO_CATEGORY, AUTO_SOURCE, KEPT_SOURCE, buildProjectDetail, cleanName,
  cleanUnit, evaluateProject, factorUnitFor, flowToOut, normUnit, tolerance,
} from './calculations.js';

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function ensureConfigured() {
  if (!configured) fail('Firebase is not configured. Add the VITE_FIREBASE_* values to frontend/.env.local.', 503);
}

let authReadyPromise;
async function waitForAuthReady() {
  if (auth.currentUser) return;
  if (!authReadyPromise) {
    authReadyPromise = new Promise((resolve) => {
      const unsubscribe = onAuthStateChanged(auth, () => {
        unsubscribe();
        resolve();
      });
    });
  }
  await authReadyPromise;
}

function asBody(options) {
  if (!options?.body) return {};
  try { return JSON.parse(options.body); } catch { return {}; }
}

function toNumberId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) fail('Invalid record ID.', 400);
  return id;
}

function checkedFactor(value) {
  if (value == null || value === '') fail('Emission factor is required.');
  const factor = Number(value);
  if (!Number.isFinite(factor) || Math.abs(factor) > 1e9) fail('Emission factor must be a finite number within the allowed range.');
  return factor;
}

async function profileFor(user) {
  ensureConfigured();
  if (user === undefined) {
    await waitForAuthReady();
    user = auth.currentUser;
  }
  if (!user) fail('Sign in to continue.', 401);
  const snap = await getDoc(doc(db, 'users', user.uid));
  if (!snap.exists()) fail('Your account is not provisioned for Carbon LCA. Contact the administrator.', 403);
  const profile = snap.data();
  if (profile.active !== true) fail('This account has been disabled. Contact the administrator.', 403);
  return { ...profile, uid: user.uid, email: user.email };
}

async function requireAdmin() {
  const profile = await profileFor();
  if (profile.role !== 'admin') fail('Administrator access required.', 403);
  return profile;
}

async function nextId(collectionName) {
  const counterRef = doc(db, 'counters', collectionName);
  return runTransaction(db, async (transaction) => {
    const snap = await transaction.get(counterRef);
    if (!snap.exists()) {
      transaction.set(counterRef, { nextId: 2 });
      return 1;
    }
    const value = Number(snap.data().nextId || 1);
    transaction.update(counterRef, { nextId: value + 1 });
    return value;
  });
}

async function readProject(projectId, profile) {
  const projectRef = doc(db, 'projects', String(projectId));
  const projectSnap = await getDoc(projectRef);
  if (!projectSnap.exists() || projectSnap.data().ownerUid !== profile.uid) fail('Project not found.', 404);
  const project = { id: Number(projectId), ...projectSnap.data() };

  const [processSnap, flowSnap] = await Promise.all([
    getDocs(query(collection(db, 'processes'), where('ownerUid', '==', profile.uid))),
    getDocs(query(collection(db, 'flows'), where('ownerUid', '==', profile.uid))),
  ]);
  const processes = processSnap.docs.map((item) => ({
    id: Number(item.id), ...item.data(), project_id: Number(item.data().projectId), flows: [],
  }))
    .filter((item) => Number(item.projectId) === Number(projectId))
    .sort((a, b) => a.order_index - b.order_index);
  const flows = flowSnap.docs.map((item) => ({ id: Number(item.id), ...item.data() }))
    .filter((item) => Number(item.projectId) === Number(projectId));
  const factorIds = [...new Set(flows.map((flow) => flow.inventory_id).filter((id) => id != null))];
  const factors = new Map();
  await Promise.all(factorIds.map(async (id) => {
    const snap = await getDoc(doc(db, 'emissionFactors', String(id)));
    if (snap.exists()) factors.set(Number(id), { id: Number(id), ...snap.data() });
  }));
  for (const flow of flows) {
    flow.inventory = flow.inventory_id == null ? null : (factors.get(Number(flow.inventory_id)) || null);
    const process = processes.find((item) => item.id === Number(flow.processId));
    if (process) {
      flow.process_id = process.id;
      process.flows.push(flow);
    }
  }
  for (const process of processes) process.flows.sort((a, b) => a.id - b.id);
  project.processes = processes;
  return project;
}

async function listProjects(profile) {
  const snap = await getDocs(query(collection(db, 'projects'), where('ownerUid', '==', profile.uid)));
  return snap.docs.map((item) => {
    const row = item.data();
    const created = row.created_at?.toDate ? row.created_at.toDate().toISOString() : row.created_at;
    return { id: Number(item.id), name: row.name, description: row.description || '', created_at: created };
  }).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id);
}

async function syncProject(projectId, profile) {
  const project = await readProject(projectId, profile);
  // Match the legacy backend: retain only the last reference output and clear
  // any invalid reference flags before calculating.
  const refs = project.processes.flatMap((process) => process.flows)
    .filter((flow) => flow.direction === 'output' && flow.is_reference_product);
  refs.slice(0, -1).forEach((flow) => { flow.is_reference_product = false; });
  project.processes.forEach((process) => process.flows.forEach((flow) => {
    if (flow.direction !== 'output') flow.is_reference_product = false;
  }));
  const calc = evaluateProject(project);
  const batch = writeBatch(db);
  for (const process of project.processes) {
    for (const flow of process.flows) {
      const fc = calc.flows.get(flow.id);
      const patch = {};
      if (flow.is_reference_product !== undefined) patch.is_reference_product = flow.is_reference_product;
      if (flow.is_auto_output && fc) patch.amount = fc.amount;
      if (Object.keys(patch).length) batch.update(doc(db, 'flows', String(flow.id)), patch);
    }
  }
  for (const [inventoryId, derived] of calc.autoItems) {
    const item = project.processes.flatMap((process) => process.flows)
      .find((flow) => flow.inventory_id === inventoryId)?.inventory;
    if (!item || item.category !== AUTO_CATEGORY) continue;
    const producerFlows = profile.role === 'admin'
      ? await getDocs(query(collection(db, 'flows'), where('inventory_id', '==', inventoryId)))
      : await getDocs(query(collection(db, 'flows'), where('ownerUid', '==', profile.uid)));
    const producedElsewhere = producerFlows.docs.some((flowDoc) => {
      const flow = flowDoc.data();
      return Number(flow.inventory_id) === inventoryId
        && flow.direction === 'output'
        && Number(flow.projectId) !== Number(projectId);
    });
    if (producedElsewhere) continue;
    batch.update(doc(db, 'emissionFactors', String(inventoryId)), {
      factor: derived.factor, unit: derived.unit,
      factor_unit: factorUnitFor(derived.unit), source: AUTO_SOURCE,
    });
  }
  await batch.commit();
  return buildProjectDetail(project, calc);
}

async function tidyAutoItems(profile) {
  const [factorSnap, flowSnap] = await Promise.all([
    getDocs(query(collection(db, 'emissionFactors'), where('ownerUid', '==', profile.uid))),
    getDocs(query(collection(db, 'flows'), where('ownerUid', '==', profile.uid))),
  ]);
  const flows = flowSnap.docs.map((item) => item.data());
  const batch = writeBatch(db);
  for (const factorDoc of factorSnap.docs.filter((item) => item.data().category === AUTO_CATEGORY)) {
    const id = Number(factorDoc.id);
    const related = flows.filter((flow) => Number(flow.inventory_id) === id);
    if (related.some((flow) => flow.direction === 'output')) continue;
    if (related.length) {
      batch.update(factorDoc.ref, { category: 'custom', source: KEPT_SOURCE, ownerUid: null });
    } else {
      batch.delete(factorDoc.ref);
    }
  }
  await batch.commit();
}

async function getInventory(profile, search = '') {
  await requireAdmin();
  const snap = await getDocs(collection(db, 'emissionFactors'));
  const term = search.trim().toLowerCase();
  return snap.docs.map((item) => ({ id: Number(item.id), ...item.data() }))
    .filter((item) => item.ownerUid == null || item.ownerUid === profile.uid)
    .filter((item) => !term || item.name.toLowerCase().includes(term))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function findInventoryByName(name, excludeId = null, profile = null) {
  let snapshots;
  if (!profile || profile.role === 'admin') {
    snapshots = [await getDocs(collection(db, 'emissionFactors'))];
  } else {
    snapshots = await Promise.all([
      getDocs(query(collection(db, 'emissionFactors'), where('ownerUid', '==', null))),
      getDocs(query(collection(db, 'emissionFactors'), where('ownerUid', '==', profile.uid))),
    ]);
  }
  return snapshots.flatMap((snap) => snap.docs.map((item) => ({ id: Number(item.id), ...item.data() })))
    .filter((item) => item.id !== excludeId && item.name.toLowerCase() === name.toLowerCase())
    .sort((a, b) => a.id - b.id)[0] || null;
}

async function inventoryItem(id) {
  const snap = await getDoc(doc(db, 'emissionFactors', String(id)));
  return snap.exists() ? { id: Number(snap.id), ...snap.data() } : null;
}

async function resolveInventory(profile, project, payload) {
  if (payload.inventory_id) {
    const existing = await inventoryItem(payload.inventory_id);
    if (!existing) fail('Inventory item not found.', 404);
    return { item: existing, created: false };
  }
  const name = cleanName(payload.new_inventory_name);
  const unit = payload.unit ? cleanUnit(payload.unit) : 'kg';
  if (payload.new_inventory_factor != null) {
    const factor = Number(payload.new_inventory_factor);
    if (!Number.isFinite(factor) || Math.abs(factor) > 1e9) fail('Emission factor must be a finite number within the allowed range.');
    payload.new_inventory_factor = factor;
  }
  if (payload.direction === 'output') {
    let candidate = name;
    let suffix = 1;
    while (true) {
      const existing = await findInventoryByName(candidate, null, profile);
      if (!existing) {
        const id = await nextId('emissionFactors');
        const item = {
          id, name: candidate, unit, factor: 0,
          factor_unit: factorUnitFor(unit), category: AUTO_CATEGORY,
          source: AUTO_SOURCE, ownerUid: profile.uid,
        };
        await setDoc(doc(db, 'emissionFactors', String(id)), item);
        return { item, created: true };
      }
      let producedElsewhere = false;
      if (existing.category === AUTO_CATEGORY) {
        const outputFlows = profile.role === 'admin'
          ? await getDocs(query(collection(db, 'flows'), where('inventory_id', '==', existing.id)))
          : await getDocs(query(collection(db, 'flows'), where('ownerUid', '==', profile.uid)));
        producedElsewhere = outputFlows.docs.some((flowDoc) => {
          const flow = flowDoc.data();
          return Number(flow.inventory_id) === existing.id
            && flow.direction === 'output'
            && Number(flow.projectId) !== Number(project.id);
        });
      }
      if (existing.category !== AUTO_CATEGORY || !producedElsewhere) return { item: existing, created: false };
      suffix += 1;
      candidate = `${name} (${project.name}${suffix > 2 ? ` ${suffix - 1}` : ''})`.slice(0, 200);
    }
  }
  const existing = await findInventoryByName(name, null, profile);
  if (existing) {
    if (payload.new_inventory_factor != null) {
      fail(`"${existing.name}" already exists in the inventory (${existing.factor} ${existing.factor_unit}). Pick it from the list instead.`, 409);
    }
    return { item: existing, created: false };
  }
  const id = await nextId('emissionFactors');
  const item = {
    id, name, unit, factor: payload.new_inventory_factor ?? 0,
    factor_unit: factorUnitFor(unit), category: 'custom',
    source: payload.new_inventory_factor != null ? 'user-added' : 'placeholder — replace with a cited factor',
    ownerUid: profile.uid,
  };
  await setDoc(doc(db, 'emissionFactors', String(id)), item);
  return { item, created: true };
}

function assertUnit(item, unit) {
  if (unit && normUnit(unit) !== normUnit(item.unit)) {
    fail(`"${item.name}" is priced per ${item.unit} (${item.factor_unit}); got "${String(unit).trim()}". Use ${item.unit}, or add an inventory item priced per ${String(unit).trim()}.`, 400);
  }
  return item.unit;
}

async function clearOtherReferences(project, keepFlowId) {
  const batch = writeBatch(db);
  let changed = 0;
  for (const process of project.processes) {
    for (const flow of process.flows) {
      if (flow.direction === 'output' && flow.is_reference_product && flow.id !== keepFlowId) {
        batch.update(doc(db, 'flows', String(flow.id)), { is_reference_product: false });
        changed += 1;
      }
    }
  }
  if (changed) await batch.commit();
}

async function addFlow(profile, processId, payload) {
  if (!['input', 'output'].includes(payload.direction)) fail('Direction must be input or output.');
  const processes = await getDocs(query(collection(db, 'processes'), where('ownerUid', '==', profile.uid)));
  const process = processes.docs.map((item) => item.data()).find((item) => Number(item.id) === processId);
  if (!process) fail('Process not found.', 404);
  const project = await readProject(process.projectId, profile);
  const currentProcess = project.processes.find((item) => item.id === processId);
  if (!currentProcess) fail('Process not found.', 404);

  if (payload.direction === 'output' && (payload.inventory_id || payload.source_flow_id)) {
    fail('An output must be a new item; give new_inventory_name.');
  }
  if (profile.role === 'worker') {
    if (payload.inventory_id) fail('Workers can only add inventory items through a process flow.', 403);
    if (payload.new_inventory_name && await findInventoryByName(payload.new_inventory_name, null, profile)) {
      fail('That item already exists. Ask an administrator to select or update it.', 409);
    } else if (!payload.new_inventory_name && !payload.source_flow_id) {
      fail('Workers can only add a new item or link an earlier process output.', 403);
    }
  }
  const routes = [Boolean(payload.inventory_id), Boolean(String(payload.new_inventory_name || '').trim()), Boolean(payload.source_flow_id)];
  if (routes.filter(Boolean).length !== 1) fail('Provide exactly one of inventory_id, new_inventory_name or source_flow_id.');
  const isInput = payload.direction === 'input';
  if (payload.amount != null) {
    const amountValue = Number(payload.amount);
    if (!Number.isFinite(amountValue) || Math.abs(amountValue) > 1e12) fail('Amount must be a finite number within the allowed range.');
    payload.amount = amountValue;
  }
  let isAuto = false;
  if (!isInput && payload.is_reference_product && !payload.include_in_mass_allocation) {
    fail('The reference product must be included in mass allocation.');
  }
  if (!isInput && !payload.include_in_mass_allocation) {
    const hasIncluded = currentProcess.flows.some((flow) => flow.direction === 'output' && !flow.is_burdened && flow.include_in_mass_allocation);
    if (!hasIncluded) fail('At least one product output must be included in mass allocation.');
  }

  let name, unit, inventoryId, amount;
  let inventory = null;
  let sourceFlowId = payload.source_flow_id == null ? null : Number(payload.source_flow_id);
  if (sourceFlowId) {
    if (!isInput) fail('Only inputs can be chained from an earlier output.');
    const source = project.processes.flatMap((item) => item.flows).find((flow) => flow.id === Number(sourceFlowId));
    if (!source || source.direction !== 'output') fail('source_flow_id must reference an existing output flow.');
    if (source.is_burdened) fail('A waste output cannot be chained into another process.');
    const sourceProcess = project.processes.find((item) => item.id === source.process_id);
    if (!sourceProcess || sourceProcess.order_index >= currentProcess.order_index) {
      fail('source_flow_id must be an output of an earlier process in this project.');
    }
    if (currentProcess.flows.some((flow) => flow.direction === 'input' && flow.source_flow_id === source.id)) {
      fail(`"${source.name}" is already chained into this process (edit its amount instead).`);
    }
    const calc = evaluateProject(project);
    const sourceCalc = calc.flows.get(source.id);
    const left = Math.max(0, sourceCalc.amount - sourceCalc.fixedTaken);
    if (payload.amount == null) {
      amount = source.amount;
      isAuto = true;
    } else {
      if (payload.amount <= 0) fail('The amount to take must be greater than 0.');
      if (payload.amount > left + tolerance(sourceCalc.amount)) fail(`Only ${left} ${source.unit} of "${source.name}" is left to take.`);
      amount = payload.amount;
    }
    name = source.name;
    unit = source.unit;
    inventoryId = source.inventory_id;
    inventory = source.inventory;
  } else {
    if (isInput && payload.amount == null) fail('amount is required for input flows.');
    if (isInput && payload.amount < 0) fail('The amount cannot be negative.');
    if (!isInput && payload.amount != null && payload.amount <= 0) fail('The output amount must be greater than 0.');
    const resolved = await resolveInventory(profile, project, payload);
    inventory = resolved.item;
    name = inventory.name;
    inventoryId = inventory.id;
    if (!isInput && payload.new_inventory_name && inventory.category === AUTO_CATEGORY) name = cleanName(payload.new_inventory_name);
    if (isInput && !resolved.created) unit = assertUnit(inventory, payload.unit);
    else unit = payload.unit ? cleanUnit(payload.unit) : inventory.unit;
    if (payload.amount != null) amount = payload.amount;
    else { amount = 0; isAuto = true; }
  }

  const id = await nextId('flows');
  const flow = {
    id, projectId: project.id, processId, ownerUid: profile.uid,
    direction: payload.direction, name, amount, unit,
    inventory_id: inventoryId ?? null, source_flow_id: sourceFlowId,
    is_burdened: isInput, is_reference_product: Boolean(payload.is_reference_product && !isInput),
    include_in_mass_allocation: isInput ? true : payload.include_in_mass_allocation !== false,
    is_auto_output: isAuto,
  };
  await setDoc(doc(db, 'flows', String(id)), flow);
  if (flow.is_reference_product) await clearOtherReferences(project, id);
  await syncProject(project.id, profile);
  return flow;
}

async function updateFlow(profile, flowId, fields) {
  const snap = await getDoc(doc(db, 'flows', String(flowId)));
  if (!snap.exists() || snap.data().ownerUid !== profile.uid) fail('Flow not found.', 404);
  const flow = { id: flowId, ...snap.data() };
  const project = await readProject(flow.projectId, profile);
  const process = project.processes.find((item) => item.id === flow.processId);
  const source = flow.direction === 'input' && flow.source_flow_id != null
    ? project.processes.flatMap((item) => item.flows).find((item) => item.id === flow.source_flow_id)
    : null;
  const chained = Boolean(source);

  if (flow.direction === 'output' && fields.inventory_id != null) fail('An output cannot be attached to an existing inventory item.');
  if (profile.role === 'worker' && Object.prototype.hasOwnProperty.call(fields, 'inventory_id')) {
    fail('Workers cannot attach existing inventory items to a flow.', 403);
  }
  const patch = { ...fields };
  if (patch.name != null) patch.name = cleanName(patch.name);
  if (Object.prototype.hasOwnProperty.call(patch, 'amount')) {
    if (patch.amount == null || patch.amount === '') fail('amount cannot be empty.');
    const amount = Number(patch.amount);
    if (!Number.isFinite(amount) || Math.abs(amount) > 1e12) fail('Amount must be a finite number within the allowed range.');
    patch.amount = amount;
    if (flow.direction === 'output' && amount <= 0) fail('The output amount must be greater than 0.');
    if (chained) {
      if (amount <= 0) fail('The amount to take must be greater than 0.');
      const sourceCalc = evaluateProject(project).flows.get(source.id);
      const fixedOthers = sourceCalc.fixedTaken - (flow.is_auto_output ? 0 : flow.amount);
      const left = Math.max(0, sourceCalc.amount - fixedOthers);
      if (amount > left + tolerance(sourceCalc.amount)) fail(`Only ${left} ${source.unit} of "${source.name}" is left to take.`);
      if (!Object.prototype.hasOwnProperty.call(patch, 'is_auto_output')) patch.is_auto_output = false;
    } else if (flow.direction === 'input' && amount < 0) {
      fail('The amount cannot be negative.');
    } else if (flow.direction === 'output' && flow.is_auto_output && !Object.prototype.hasOwnProperty.call(patch, 'is_auto_output')) {
      patch.is_auto_output = false;
    }
  }
  if (patch.is_auto_output != null && !(flow.direction === 'output' || chained)) {
    fail('Only outputs and chained inputs can have an automatic amount.');
  }
  if (patch.is_reference_product && flow.direction !== 'output') fail('Only an output can be the reference product.');
  if (patch.include_in_mass_allocation != null && flow.direction !== 'output') fail('Only an output can be included in mass allocation.');
  if (flow.direction === 'output') {
    const targetBurdened = patch.is_burdened ?? flow.is_burdened;
    const targetIncluded = patch.include_in_mass_allocation ?? flow.include_in_mass_allocation;
    const targetReference = patch.is_reference_product ?? flow.is_reference_product;
    if (targetReference && (targetBurdened || !targetIncluded)) fail('The reference product must be included in mass allocation.');
    if (targetBurdened || !targetIncluded) {
      const otherOutputs = process.flows.filter((item) => item.direction === 'output' && !item.is_burdened && item.id !== flow.id);
      const hasOtherIncluded = otherOutputs.some((item) => item.include_in_mass_allocation);
      const hasOtherProduct = otherOutputs.length > 0;
      const productsAfter = !targetBurdened || hasOtherProduct;
      if (productsAfter && !hasOtherIncluded) fail('At least one product output must remain included in mass allocation.');
    }
  }
  if (patch.unit != null) {
    const unit = cleanUnit(patch.unit);
    if (chained) fail('A chained input uses the unit of the output it comes from.');
    if (flow.direction === 'input' && flow.inventory_id != null) {
      const item = await inventoryItem(flow.inventory_id);
      if (item) assertUnit(item, unit);
    }
    patch.unit = unit;
  }
  if (patch.inventory_id != null) {
    const item = await inventoryItem(patch.inventory_id);
    if (!item) fail('Inventory item not found.', 404);
    if (flow.direction === 'input' && !chained) assertUnit(item, patch.unit || flow.unit);
  }
  if (patch.is_reference_product) await clearOtherReferences(project, flow.id);
  await updateDoc(doc(db, 'flows', String(flowId)), patch);
  if (flow.direction === 'output' && (patch.name || patch.unit)) {
    const allFlows = project.processes.flatMap((item) => item.flows);
    const batch = writeBatch(db);
    let changed = 0;
    for (const dependent of allFlows.filter((item) => item.source_flow_id === flow.id)) {
      const depPatch = {};
      if (patch.name) depPatch.name = patch.name;
      if (patch.unit) depPatch.unit = patch.unit;
      batch.update(doc(db, 'flows', String(dependent.id)), depPatch);
      changed += 1;
    }
    if (changed) await batch.commit();
  }
  await syncProject(flow.projectId, profile);
  if (Object.prototype.hasOwnProperty.call(patch, 'inventory_id')) await tidyAutoItems(profile);
  return { ...flow, ...patch };
}

async function deleteFlow(profile, flowId) {
  const snap = await getDoc(doc(db, 'flows', String(flowId)));
  if (!snap.exists() || snap.data().ownerUid !== profile.uid) fail('Flow not found.', 404);
  const flow = { id: flowId, ...snap.data() };
  const project = await readProject(flow.projectId, profile);
  let removed = 0;
  const batch = writeBatch(db);
  if (flow.direction === 'output') {
    if (!flow.is_burdened && flow.include_in_mass_allocation) {
      const process = project.processes.find((item) => item.id === flow.processId);
      const others = process.flows.filter((item) => item.direction === 'output' && !item.is_burdened && item.id !== flow.id);
      if (others.length && !others.some((item) => item.include_in_mass_allocation)) {
        fail('Include another product output in mass allocation before removing this one.');
      }
    }
    for (const dependent of project.processes.flatMap((item) => item.flows).filter((item) => item.source_flow_id === flow.id)) {
      batch.delete(doc(db, 'flows', String(dependent.id)));
      removed += 1;
    }
  }
  batch.delete(doc(db, 'flows', String(flowId)));
  await batch.commit();
  await syncProject(flow.projectId, profile);
  await tidyAutoItems(profile);
  return { ok: true, removed_dependent_inputs: removed };
}

async function deleteProcess(profile, processId) {
  const processSnap = await getDoc(doc(db, 'processes', String(processId)));
  if (!processSnap.exists() || processSnap.data().ownerUid !== profile.uid) fail('Process not found.', 404);
  const process = { id: processId, ...processSnap.data() };
  const project = await readProject(process.projectId, profile);
  const outputIds = process.flows.filter((flow) => flow.direction === 'output').map((flow) => flow.id);
  const dependents = project.processes.flatMap((item) => item.flows).filter((flow) => outputIds.includes(flow.source_flow_id));
  const batch = writeBatch(db);
  process.flows.forEach((flow) => batch.delete(doc(db, 'flows', String(flow.id))));
  dependents.forEach((flow) => batch.delete(doc(db, 'flows', String(flow.id))));
  batch.delete(doc(db, 'processes', String(processId)));
  await batch.commit();
  await syncProject(process.projectId, profile);
  await tidyAutoItems(profile);
  return { ok: true, removed_dependent_inputs: dependents.length };
}

async function inventoryMutation(profile, path, method, body, queryString = '') {
  await requireAdmin();
  if (path === '/inventory' && method === 'GET') {
    const url = new URL(`https://local.invalid${path}${queryString || ''}`);
    return getInventory(profile, url.searchParams.get('search') || '');
  }
  if (path === '/inventory' && method === 'POST') {
    const name = cleanName(body.name);
    const unit = cleanUnit(body.unit);
    if (await findInventoryByName(name, null, profile)) fail('An inventory item with this name already exists.');
    const id = await nextId('emissionFactors');
    const item = {
      id, name, unit, factor: checkedFactor(body.factor), factor_unit: factorUnitFor(unit),
      category: body.category || 'custom', source: body.source || 'user-added', ownerUid: null,
    };
    await setDoc(doc(db, 'emissionFactors', String(id)), item);
    return item;
  }
  const match = path.match(/^\/inventory\/(\d+)$/);
  if (!match) fail('Unknown inventory operation.', 404);
  const id = Number(match[1]);
  const item = await inventoryItem(id);
  if (!item) fail('Not found.', 404);
  if (method === 'PUT') {
    const name = cleanName(body.name);
    const duplicate = await findInventoryByName(name, id, profile);
    if (duplicate) fail('Another inventory item already uses this name.');
    const keepsAuto = item.category === AUTO_CATEGORY && body.category === AUTO_CATEGORY;
    const unit = keepsAuto ? item.unit : cleanUnit(body.unit);
    const patch = { name };
    if (!keepsAuto) {
      patch.unit = unit;
      patch.factor = checkedFactor(body.factor);
      patch.factor_unit = factorUnitFor(unit);
      patch.category = body.category || 'custom';
      patch.source = body.source || 'user-edited';
    }
    await updateDoc(doc(db, 'emissionFactors', String(id)), patch);
    if (!keepsAuto && unit !== item.unit) {
      const flowSnap = await getDocs(query(collection(db, 'flows'), where('inventory_id', '==', id)));
      const batch = writeBatch(db);
      flowSnap.docs.forEach((flowDoc) => {
        const flow = flowDoc.data();
        if (flow.direction === 'input' && flow.source_flow_id == null) batch.update(flowDoc.ref, { unit });
      });
      await batch.commit();
    }
    if (!keepsAuto) {
      const usedFlows = await getDocs(query(collection(db, 'flows'), where('inventory_id', '==', id)));
      const profileByProject = new Map();
      usedFlows.docs.forEach((flowDoc) => {
        const flow = flowDoc.data();
        profileByProject.set(Number(flow.projectId), flow.ownerUid);
      });
      for (const [projectId, ownerUid] of profileByProject) {
        await syncProject(projectId, { uid: ownerUid, role: 'admin' });
      }
    }
    return { ...item, ...patch };
  }
  if (method === 'DELETE') {
    const url = new URL(`https://local.invalid/${queryString || ''}`);
    const force = url.searchParams.get('force') === 'true';
    const flowSnap = await getDocs(query(collection(db, 'flows'), where('inventory_id', '==', id)));
    if (!flowSnap.empty && !force) {
      const projects = new Set(flowSnap.docs.map((flowDoc) => flowDoc.data().projectId));
      fail(`"${item.name}" is used by ${flowSnap.size} flow(s) in ${projects.size} project(s).`, 409);
    }
    const affected = new Map();
    const batch = writeBatch(db);
    flowSnap.docs.forEach((flowDoc) => {
      const flow = flowDoc.data();
      affected.set(Number(flow.projectId), flow.ownerUid);
      batch.update(flowDoc.ref, { inventory_id: null });
    });
    batch.delete(doc(db, 'emissionFactors', String(id)));
    await batch.commit();
    for (const [projectId, ownerUid] of affected) {
      await syncProject(projectId, { uid: ownerUid, role: 'admin' });
    }
    return { ok: true, detached_flows: flowSnap.size };
  }
  fail('Unsupported inventory operation.', 405);
}

async function dispatch(path, options = {}) {
  ensureConfigured();
  const method = (options.method || 'GET').toUpperCase();
  const body = asBody(options);
  const [pathname, queryString = ''] = path.split('?');
  const profile = await profileFor();

  if (pathname === '/auth/me' && method === 'GET') {
    return { role: profile.role, username: profile.username, email: profile.email, uid: profile.uid };
  }
  if (pathname === '/auth/logout' && method === 'POST') {
    await signOut(auth);
    return { ok: true };
  }
  if (pathname === '/auth/password' && method === 'POST') {
    if (body.target_email || body.target_username) {
      await requireAdmin();
      const adminCredential = EmailAuthProvider.credential(profile.email, body.current_password || '');
      await reauthenticateWithCredential(auth.currentUser, adminCredential);
      const email = String(body.target_email || '').trim().toLowerCase();
      if (!email.includes('@')) fail('Enter the worker email address.');
      const workerSnap = await getDocs(query(collection(db, 'users'), where('email', '==', email)));
      if (!workerSnap.empty) {
        await sendPasswordResetEmail(auth, email);
        return { username: workerSnap.docs[0].data().username, email, created: false, resetEmailSent: true };
      }
      if (String(body.new_password || '').length < 12 || !/[A-Za-z]/.test(body.new_password) || !/\d/.test(body.new_password)) {
        fail('Use at least 12 characters, including a letter and a number for a new worker account.');
      }
      const username = String(body.target_username || email).trim().toLowerCase();
      let credential;
      try {
        credential = await createUserWithEmailAndPassword(secondaryAuth, email, body.new_password);
        const worker = {
          uid: credential.user.uid, email, username, role: 'worker', active: true,
        };
        await setDoc(doc(db, 'users', credential.user.uid), worker);
      } catch (error) {
        if (secondaryAuth.currentUser) {
          try { await deleteUser(secondaryAuth.currentUser); } catch { /* manual cleanup may be needed */ }
        }
        throw error;
      } finally {
        if (secondaryAuth.currentUser) await signOut(secondaryAuth);
      }
      return { username, email, created: true };
    }
    if (body.new_password !== body.confirm_password) fail('The new passwords do not match.');
    if (String(body.new_password || '').length < 12 || !/[A-Za-z]/.test(body.new_password) || !/\d/.test(body.new_password)) {
      fail('Use at least 12 characters, including a letter and a number.');
    }
    const credential = EmailAuthProvider.credential(profile.email, body.current_password || '');
    await reauthenticateWithCredential(auth.currentUser, credential);
    await updatePassword(auth.currentUser, body.new_password);
    return { username: profile.username, changed: true };
  }
  if (pathname === '/auth/workers' && method === 'GET') {
    await requireAdmin();
    const snap = await getDocs(query(collection(db, 'users'), where('role', '==', 'worker')));
    return snap.docs.filter((item) => item.data().active === true)
      .map((item) => ({ username: item.data().username, email: item.data().email }))
      .sort((a, b) => a.username.localeCompare(b.username));
  }
  const workerDelete = pathname.match(/^\/auth\/workers\/(.+)$/);
  if (workerDelete && method === 'DELETE') {
    await requireAdmin();
    const username = decodeURIComponent(workerDelete[1]).toLowerCase();
    const users = await getDocs(query(collection(db, 'users'), where('username', '==', username)));
    const target = users.docs.find((item) => item.data().role === 'worker' && item.data().active);
    if (!target) fail('Worker account not found.', 404);
    const projectsSnap = await getDocs(query(collection(db, 'projects'), where('ownerUid', '==', target.id)));
    const adminUid = profile.uid;
    const batch = writeBatch(db);
    let transferred = 0;
    for (const projectDoc of projectsSnap.docs) {
      batch.update(projectDoc.ref, { ownerUid: adminUid });
      transferred += 1;
    }
    const processesSnap = await getDocs(query(collection(db, 'processes'), where('ownerUid', '==', target.id)));
    const flowsSnap = await getDocs(query(collection(db, 'flows'), where('ownerUid', '==', target.id)));
    const factorsSnap = await getDocs(query(collection(db, 'emissionFactors'), where('ownerUid', '==', target.id)));
    processesSnap.docs.forEach((item) => batch.update(item.ref, { ownerUid: adminUid }));
    flowsSnap.docs.forEach((item) => batch.update(item.ref, { ownerUid: adminUid }));
    factorsSnap.docs.forEach((item) => batch.update(item.ref, { ownerUid: adminUid }));
    batch.update(target.ref, { active: false });
    await batch.commit();
    return { username, transferred_projects: transferred, deactivated: true };
  }

  if (pathname === '/inventory' || pathname.startsWith('/inventory/')) {
    return inventoryMutation(profile, pathname, method, body, queryString ? `?${queryString}` : '');
  }

  if (pathname === '/projects' && method === 'GET') return listProjects(profile);
  if (pathname === '/projects' && method === 'POST') {
    const name = cleanName(body.name, 'Project name');
    if (String(body.description || '').length > 2000) fail('Description is too long.');
    const id = await nextId('projects');
    const project = {
      id, name, description: String(body.description || '').trim(),
      created_at: new Date().toISOString(), ownerUid: profile.uid,
    };
    await setDoc(doc(db, 'projects', String(id)), project);
    return { id, name, description: project.description, created_at: project.created_at };
  }

  const projectMatch = pathname.match(/^\/projects\/(\d+)(?:\/(processes|calculate))?$/);
  if (projectMatch) {
    const projectId = Number(projectMatch[1]);
    const action = projectMatch[2];
    if (!action && method === 'GET') return buildProjectDetail(await readProject(projectId, profile));
    if (!action && method === 'DELETE') {
      const project = await readProject(projectId, profile);
      const batch = writeBatch(db);
      project.processes.forEach((process) => {
        process.flows.forEach((flow) => batch.delete(doc(db, 'flows', String(flow.id))));
        batch.delete(doc(db, 'processes', String(process.id)));
      });
      batch.delete(doc(db, 'projects', String(projectId)));
      await batch.commit();
      await tidyAutoItems(profile);
      return { ok: true };
    }
    if (action === 'calculate' && method === 'POST') return syncProject(projectId, profile);
    if (action === 'processes' && method === 'POST') {
      const project = await readProject(projectId, profile);
      const name = cleanName(body.name, 'Process name');
      const id = await nextId('processes');
      const order = project.processes.reduce((max, item) => Math.max(max, item.order_index), 0) + 1;
      const process = { id, projectId, name, order_index: order, ownerUid: profile.uid };
      await setDoc(doc(db, 'processes', String(id)), process);
      return { id, project_id: projectId, name, order_index: order, flows: [], process_emission: 0 };
    }
  }

  const processMatch = pathname.match(/^\/processes\/(\d+)(?:\/(flows|available-inputs))?$/);
  if (processMatch) {
    const processId = Number(processMatch[1]);
    const action = processMatch[2];
    const processSnap = await getDoc(doc(db, 'processes', String(processId)));
    if (!processSnap.exists() || processSnap.data().ownerUid !== profile.uid) fail('Process not found.', 404);
    const process = { id: processId, ...processSnap.data() };
    if (!action && method === 'PUT') {
      const name = cleanName(body.name, 'Process name');
      await updateDoc(doc(db, 'processes', String(processId)), { name });
      const project = await readProject(process.projectId, profile);
      return buildProjectDetail(project).processes.find((item) => item.id === processId);
    }
    if (!action && method === 'DELETE') return deleteProcess(profile, processId);
    if (action === 'flows' && method === 'POST') return addFlow(profile, processId, body);
    if (action === 'available-inputs' && method === 'GET') {
      const project = await readProject(process.projectId, profile);
      const calc = evaluateProject(project);
      const already = new Set(process.flows.filter((flow) => flow.direction === 'input' && flow.source_flow_id != null).map((flow) => flow.source_flow_id));
      return project.processes.filter((item) => item.order_index < process.order_index)
        .flatMap((item) => item.flows)
        .filter((flow) => flow.direction === 'output' && !flow.is_burdened && !already.has(flow.id))
        .map((flow) => flowToOut(flow, calc))
        .filter((flow) => flow.remaining > tolerance(flow.amount));
    }
  }

  const flowMatch = pathname.match(/^\/flows\/(\d+)$/);
  if (flowMatch) {
    const flowId = Number(flowMatch[1]);
    if (method === 'PUT') return updateFlow(profile, flowId, body);
    if (method === 'DELETE') return deleteFlow(profile, flowId);
  }

  fail(`Unsupported operation: ${method} ${pathname}`, 404);
}

export async function api(path, options = {}) {
  ensureConfigured();
  const method = (options.method || 'GET').toUpperCase();
  if (path === '/auth/login' && method === 'POST') {
    const body = asBody(options);
    const email = String(body.email || body.username || '').trim().toLowerCase();
    if (!email.includes('@')) fail('Sign-in now uses your registered email address.');
    let credential;
    try {
      credential = await signInWithEmailAndPassword(auth, email, body.password || '');
    } catch (error) {
      if (['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password', 'auth/invalid-email'].includes(error.code)) {
        fail('Invalid email address or password.', 401);
      }
      throw error;
    }
    try {
      const profile = await profileFor(credential.user);
      if (body.role && profile.role !== body.role) fail(`This account is not registered as ${body.role === 'admin' ? 'an administrator' : 'a worker'}.`, 403);
      return { role: profile.role, username: profile.username, email: profile.email, uid: profile.uid };
    } catch (error) {
      await signOut(auth);
      throw error;
    }
  }
  return dispatch(path, options);
}

export const json = (method, body) => ({ method, body: JSON.stringify(body) });


export function formatNumber(value, digits = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return Number(value).toLocaleString('en-IN', { maximumFractionDigits: digits });
}

export function formatCompact(value) {
  const number = Number(value || 0);
  if (Math.abs(number) >= 1_000_000) return `${formatNumber(number / 1_000_000, 2)}M`;
  if (Math.abs(number) >= 1_000) return `${formatNumber(number / 1_000, 2)}k`;
  return formatNumber(number, 2);
}

export function sumByUnit(rows) {
  const grouped = new Map();
  rows.forEach((row) => {
    const key = String(row.unit || '').trim().toLowerCase();
    const entry = grouped.get(key) || { unit: String(row.unit || '').trim(), total: 0 };
    entry.total += Number(row.amount || 0);
    grouped.set(key, entry);
  });
  return [...grouped.values()].map((entry) => `${formatNumber(entry.total)} ${entry.unit}`.trim()).join(' · ') || '—';
}
