import { parseEmissionFactorData } from './efInventoryParser.js';

export { parseEmissionFactorRows } from './efInventoryParser.js';

export const EF_FIELDS = [
  ['method', 'Method'],
  ['category', 'Category'],
  ['indicator', 'Indicator'],
  ['activityUuidProductUuid', 'Activity UUID_Product UUID'],
  ['activityName', 'Activity Name'],
  ['geography', 'Geography'],
  ['referenceProductName', 'Reference Product Name'],
  ['referenceProductUnit', 'Reference Product Unit'],
  ['referenceProductAmount', 'Reference Product Amount'],
  ['kgCo2Eq', 'kg CO2-Eq'],
];

const loadXLSX = () => import('xlsx');
export async function parseEmissionFactorFile(file) {
  const buffer = await file.arrayBuffer();
  if (typeof Worker === 'undefined') return parseEmissionFactorData(buffer, file.name);

  const worker = new Worker(new URL('./efInventory.worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.error) reject(new Error(data.error));
      else resolve(data.records);
    };
    worker.onerror = (error) => reject(new Error(error.message || 'The workbook could not be parsed.'));
    worker.postMessage({ buffer, filename: file.name }, [buffer]);
  }).finally(() => worker.terminate());
}

function asExportRecord(item) {
  const legacy = item.emission_factor || item;
  return {
    method: legacy.method || '',
    category: legacy.ef_category || legacy.methodologyCategory || (legacy.category && !legacy.inventory_category ? '' : legacy.category) || '',
    indicator: legacy.indicator || '',
    activityUuidProductUuid: legacy.activityUuidProductUuid || legacy.activity_uuid_product_uuid || '',
    activityName: legacy.activityName || legacy.activity_name || legacy.name || '',
    geography: legacy.geography || '',
    referenceProductName: legacy.referenceProductName || legacy.reference_product_name || legacy.name || '',
    referenceProductUnit: legacy.referenceProductUnit || legacy.reference_product_unit || legacy.unit || '',
    referenceProductAmount: Number(legacy.referenceProductAmount ?? legacy.reference_product_amount ?? 1),
    kgCo2Eq: Number(legacy.kgCo2Eq ?? legacy.kg_co2_eq ?? legacy.factor ?? 0),
  };
}

export async function exportInventory(records, filename = 'emission-factor-inventory.xlsx') {
  const XLSX = await loadXLSX();
  const rows = records.map((item) => {
    const record = asExportRecord(item);
    return Object.fromEntries(EF_FIELDS.map(([key, label]) => [label, record[key]]));
  });
  const sheet = XLSX.utils.json_to_sheet(rows, { header: EF_FIELDS.map(([, label]) => label) });
  sheet['!cols'] = EF_FIELDS.map(([, label]) => ({ wch: Math.max(label.length + 2, 20) }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Emission Factors');
  XLSX.writeFile(workbook, filename);
}

export async function exportProcess(project, filename = 'process-emissions.xlsx') {
  const XLSX = await loadXLSX();
  const rows = [];
  for (const process of project.processes || []) {
    const inputs = (process.flows || []).filter((flow) => flow.direction === 'input');
    for (const flow of inputs) {
      if (flow.direction !== 'input') continue;
      const ef = asExportRecord(flow.emission_factor || flow.inventory || {});
      const emissions = Number(flow.emission ?? 0);
      rows.push({
        'Process Stage': process.name,
        'Flow Direction': 'Input',
        'Process Stage Direct kg CO2-Eq': Number(process.direct_emission || 0),
        'Process Stage Carried kg CO2-Eq': Number(process.carried_emission || 0),
        'Process Input Quantity': Number(flow.amount || 0),
        'Process Input Unit': flow.unit || '',
        ...Object.fromEntries(EF_FIELDS.map(([key, label]) => [label, ef[key]])),
        Source: flow.emission_factor_source || flow.inventory_source || (flow.inventory_id ? 'Main Inventory' : 'Process input'),
        'Calculated kg CO2-Eq': emissions,
      });
    }
    if (!inputs.length) {
      rows.push({
        'Process Stage': process.name,
        'Flow Direction': 'Stage',
        'Process Stage Direct kg CO2-Eq': Number(process.direct_emission || 0),
        'Process Stage Carried kg CO2-Eq': Number(process.carried_emission || 0),
      });
    }
  }
  rows.push({ 'Process Stage': 'TOTAL', 'Calculated kg CO2-Eq': Number(project.total_emission || 0) });
  const headers = [
    'Process Stage', 'Flow Direction', 'Process Stage Direct kg CO2-Eq',
    'Process Stage Carried kg CO2-Eq', 'Process Input Quantity', 'Process Input Unit',
    ...EF_FIELDS.map(([, label]) => label), 'Source', 'Calculated kg CO2-Eq',
  ];
  const sheet = XLSX.utils.json_to_sheet(rows, { header: headers });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Process Emissions');
  XLSX.writeFile(workbook, filename);
}

export function importedFactorPayload(record) {
  return {
    ...record,
    name: record.activityName || record.referenceProductName,
    unit: record.referenceProductUnit,
    factor: record.kgCo2Eq / record.referenceProductAmount,
    factor_unit: `kg CO2-eq/${record.referenceProductUnit}`,
    inventory_category: 'custom',
    source: 'Excel import',
  };
}
