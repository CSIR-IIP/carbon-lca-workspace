// Faithful JavaScript port of the original FastAPI LCA calculation engine.
// Keep this module pure: it calculates from source flows and emission factors,
// without writing to Firestore.
export const AUTO_CATEGORY = 'process output';
export const AUTO_SOURCE = 'calculated from process';
export const KEPT_SOURCE = 'kept after producer was removed';
export const MAX_EMISSION_FACTOR = 1e12;

export function isValidEmissionFactor(value) {
  const factor = Number(value);
  return Number.isFinite(factor) && Math.abs(factor) <= MAX_EMISSION_FACTOR;
}

export function cleanName(value, what = 'Name') {
  const name = String(value ?? '').trim();
  if (!name) throw new Error(`${what} cannot be empty.`);
  if (name.length > 200) throw new Error(`${what} is too long (max 200 characters).`);
  return name;
}

export function cleanUnit(value) {
  const unit = String(value ?? '').trim();
  if (!unit) throw new Error('Unit cannot be empty.');
  if (unit.length > 30) throw new Error('Unit is too long (max 30 characters).');
  return unit;
}

export const normUnit = (unit) => String(unit ?? '').trim().toLowerCase();
export const factorUnitFor = (unit) => `kg CO2-eq/${unit}`;
export const tolerance = (value) => 1e-9 * Math.max(1, Math.abs(Number(value) || 0));

const LEGACY_INVENTORY_CATEGORIES = new Set([
  'custom', 'energy', 'feedstock', 'chemical', 'utility', 'transport', 'waste',
  'general', AUTO_CATEGORY,
]);

export function normalizeEmissionFactor(item = {}) {
  const legacyCategory = LEGACY_INVENTORY_CATEGORIES.has(item.category) ? item.category : '';
  const rawReferenceProductAmount = item.referenceProductAmount ?? item.reference_product_amount ?? 1;
  const referenceProductAmount = String(rawReferenceProductAmount).trim() ? Number(rawReferenceProductAmount) : 1;
  const hasValidReferenceProductAmount = Number.isFinite(referenceProductAmount) && referenceProductAmount !== 0;
  const rawValue = item.kgCo2Eq ?? item.kg_co2_eq;
  const factor = rawValue == null
    ? Number(item.factor ?? 0)
    : Number(rawValue) / (hasValidReferenceProductAmount ? referenceProductAmount : 1);
  const unit = item.referenceProductUnit || item.reference_product_unit || item.unit || 'kg';
  return {
    ...item,
    method: item.method || '',
    category: legacyCategory ? '' : (item.category || ''),
    inventory_category: item.inventory_category || legacyCategory || 'custom',
    activityUuidProductUuid: item.activityUuidProductUuid || item.activity_uuid_product_uuid || '',
    activityName: item.activityName || item.activity_name || item.name || '',
    geography: item.geography || '',
    referenceProductName: item.referenceProductName || item.reference_product_name || item.name || '',
    referenceProductUnit: unit,
    referenceProductAmount: hasValidReferenceProductAmount ? referenceProductAmount : 1,
    kgCo2Eq: rawValue == null ? Number(item.factor ?? 0) : Number(rawValue),
    name: item.name || item.activityName || item.activity_name || item.referenceProductName || item.reference_product_name || '',
    unit,
    factor,
    factor_unit: item.factor_unit || factorUnitFor(unit),
  };
}

export function emissionFactorKey(item) {
  const normalize = (value) => String(value ?? '').trim().toLowerCase();
  return JSON.stringify([
    normalize(item.activityUuidProductUuid || item.activity_uuid_product_uuid),
    normalize(item.activityName || item.activity_name || item.name),
    normalize(item.method),
    normalize(item.category || item.ef_category),
    normalize(item.indicator),
    normalize(item.geography),
    normalize(item.referenceProductName || item.reference_product_name || item.name),
    normalize(item.referenceProductUnit || item.reference_product_unit || item.unit),
    Number(item.referenceProductAmount ?? item.reference_product_amount ?? 1),
    Number(item.kgCo2Eq ?? item.kg_co2_eq ?? item.factor ?? 0),
  ]);
}

export function sameEmissionFactor(left, right) {
  return emissionFactorKey(left) === emissionFactorKey(right);
}

export function evaluateProject(project) {
  const calc = {
    flows: new Map(),
    processes: new Map(),
    usedBy: new Map(),
    autoItems: new Map(),
    total: 0,
  };
  const processes = [...(project.processes || [])].sort((a, b) => a.order_index - b.order_index);
  const produced = new Map();
  const derived = new Map();
  const outputIndex = new Map();

  processes.forEach((process, index) => {
    (process.flows || []).forEach((flow) => {
      if (flow.direction === 'output' && !flow.is_burdened) outputIndex.set(flow.id, index);
    });
  });

  const groups = new Map();
  processes.forEach((process, index) => {
    (process.flows || []).forEach((flow) => {
      const sourceIndex = outputIndex.get(flow.source_flow_id);
      if (flow.direction === 'input' && flow.source_flow_id != null
          && sourceIndex !== undefined && sourceIndex < index) {
        const group = groups.get(flow.source_flow_id) || { fixed: 0, auto: 0 };
        if (flow.is_auto_output) group.auto += 1;
        else group.fixed += Number(flow.amount || 0);
        groups.set(flow.source_flow_id, group);
      }
    });
  });

  for (const process of processes) {
    const pc = { direct: 0, carried: 0, allocBase: 0 };
    let inputAmount = 0;

    for (const flow of (process.flows || []).filter((item) => item.direction === 'input')) {
      const fc = {
        amount: Number(flow.amount || 0), emission: 0, factor: null,
        factorUnit: null, carried: false, share: null, consumed: 0,
        fixedTaken: 0, overConsumed: false,
      };
      const source = flow.source_flow_id != null ? produced.get(flow.source_flow_id) : null;
      const group = groups.get(flow.source_flow_id);

      if (source && group) {
        fc.carried = true;
        if (flow.is_auto_output) {
          fc.amount = group.auto > 0 ? Math.max(0, source.amount - group.fixed) / group.auto : 0;
        } else if (group.fixed > source.amount) {
          fc.amount = Number(flow.amount || 0) * (source.amount / group.fixed);
        } else {
          fc.amount = Number(flow.amount || 0);
        }
        source.consumed += fc.amount;
        fc.factor = source.factor;
        fc.factorUnit = source.factorUnit;
        calc.usedBy.set(flow.source_flow_id, (calc.usedBy.get(flow.source_flow_id) || 0) + 1);
      } else if (flow.inventory) {
        fc.factor = derived.has(flow.inventory.id) ? derived.get(flow.inventory.id) : Number(flow.inventory.factor);
        fc.factorUnit = flow.inventory.factor_unit;
      }

      if (flow.is_burdened && fc.factor != null) fc.emission = fc.amount * fc.factor;
      if (fc.carried) pc.carried += fc.emission;
      else pc.direct += fc.emission;
      inputAmount += fc.amount;
      calc.flows.set(flow.id, fc);
    }

    const outputs = (process.flows || []).filter((item) => item.direction === 'output');
    const typedSum = outputs.filter((item) => !item.is_auto_output)
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const autos = outputs.filter((item) => item.is_auto_output && !item.is_burdened);
    const autoEach = autos.length ? Math.max(0, inputAmount - typedSum) / autos.length : 0;
    const products = [];

    for (const output of outputs) {
      const amount = output.is_auto_output
        ? (output.is_burdened ? inputAmount : autoEach)
        : Number(output.amount || 0);
      const fc = {
        amount, emission: 0, factor: null, factorUnit: null, carried: false,
        share: null, consumed: 0, fixedTaken: 0, overConsumed: false,
      };
      calc.flows.set(output.id, fc);
      if (output.is_burdened) {
        if (output.inventory) {
          fc.factor = derived.has(output.inventory.id) ? derived.get(output.inventory.id) : Number(output.inventory.factor);
          fc.factorUnit = output.inventory.factor_unit;
          fc.emission = fc.amount * fc.factor;
          pc.direct += fc.emission;
        }
      } else {
        products.push({ output, calc: fc });
      }
    }

    pc.allocBase = products
      .filter(({ output }) => output.include_in_mass_allocation)
      .reduce((sum, { calc: fc }) => sum + fc.amount, 0);

    for (const { output, calc: fc } of products) {
      const included = output.include_in_mass_allocation && pc.allocBase > 0;
      fc.share = included ? fc.amount / pc.allocBase : 0;
      fc.emission = (pc.direct + pc.carried) * fc.share;
      fc.factor = fc.amount > 0 ? fc.emission / fc.amount : null;
      fc.factorUnit = `kg CO2-eq/${output.unit}`;
      fc.fixedTaken = groups.get(output.id)?.fixed || 0;
      fc.overConsumed = fc.fixedTaken > fc.amount + tolerance(fc.amount);
      produced.set(output.id, fc);
      const inventory = output.inventory;
      if (inventory && (inventory.inventory_category || inventory.category) === AUTO_CATEGORY && fc.factor != null) {
        derived.set(inventory.id, fc.factor);
        calc.autoItems.set(inventory.id, { factor: fc.factor, unit: output.unit });
      }
    }

    calc.processes.set(process.id, pc);
    calc.total += pc.direct;
  }

  return calc;
}

export function flowToOut(flow, calc) {
  const fc = calc.flows.get(flow.id) || {
    amount: Number(flow.amount || 0), emission: 0, factor: null,
    factorUnit: null, carried: false, share: null, consumed: 0,
    fixedTaken: 0, overConsumed: false,
  };
  const isOutput = flow.direction === 'output';
  return {
    id: flow.id,
    process_id: flow.process_id,
    direction: flow.direction,
    name: flow.name,
    amount: fc.amount,
    unit: flow.unit,
    inventory_id: flow.inventory_id ?? null,
    source_flow_id: flow.source_flow_id ?? null,
    is_burdened: Boolean(flow.is_burdened),
    is_reference_product: Boolean(flow.is_reference_product),
    include_in_mass_allocation: flow.include_in_mass_allocation !== false,
    is_auto_output: Boolean(flow.is_auto_output),
    is_carried: Boolean(fc.carried),
    used_by: calc.usedBy.get(flow.id) || 0,
    consumed: isOutput ? fc.consumed : 0,
    remaining: isOutput ? Math.max(0, fc.amount - fc.fixedTaken) : 0,
    over_consumed: isOutput ? Boolean(fc.overConsumed) : false,
    factor: fc.factor,
    factor_unit: fc.factorUnit,
    emission: fc.emission,
    share: fc.share,
    emission_factor: flow.inventory ? normalizeEmissionFactor(flow.inventory) : null,
    emission_factor_source: flow.inventory_source || flow.inventory?.inventory_source || null,
  };
}

export function buildProjectDetail(project, calc = evaluateProject(project)) {
  let referenceFlow = null;
  const processes = [...(project.processes || [])]
    .sort((a, b) => a.order_index - b.order_index)
    .map((process) => {
      const pc = calc.processes.get(process.id) || { direct: 0, carried: 0, allocBase: 0 };
      const flows = (process.flows || []).map((flow) => {
        if (flow.direction === 'output' && flow.is_reference_product) referenceFlow = flow;
        return flowToOut(flow, calc);
      });
      return {
        id: process.id,
        project_id: process.project_id,
        name: process.name,
        order_index: process.order_index,
        flows,
        process_emission: pc.direct + pc.carried,
        direct_emission: pc.direct,
        carried_emission: pc.carried,
        allocation_base: pc.allocBase,
      };
    });

  const total = calc.total;
  const contribution = {};
  for (const process of processes) {
    const direct = calc.processes.get(process.id)?.direct || 0;
    contribution[String(process.id)] = total > 0 ? Number((direct / total * 100).toFixed(4)) : 0;
  }

  let referenceAmount = null;
  let referenceUnit = null;
  let perReference = null;
  if (referenceFlow) {
    const fc = calc.flows.get(referenceFlow.id);
    referenceAmount = fc?.amount ?? null;
    referenceUnit = referenceFlow.unit;
    perReference = fc && fc.amount > 0 ? fc.emission / fc.amount : null;
  }

  const createdAt = project.created_at?.toDate
    ? project.created_at.toDate().toISOString()
    : (project.created_at instanceof Date ? project.created_at.toISOString() : project.created_at);

  return {
    id: project.id,
    name: project.name,
    description: project.description || '',
    created_at: createdAt,
    processes,
    total_emission: Number(total.toFixed(4)),
    reference_amount: referenceAmount,
    reference_unit: referenceUnit,
    emission_per_reference_unit: perReference == null ? null : Number(perReference.toFixed(4)),
    process_contribution_pct: contribution,
  };
}
