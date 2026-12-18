import test from 'node:test';
import assert from 'node:assert/strict';
import { emissionFactorKey, normalizeEmissionFactor, sameEmissionFactor } from './calculations.js';
import { parseEmissionFactorFile, parseEmissionFactorRows } from './efInventory.js';

test('normalizes kg CO2-Eq by the reference-product amount without mutating its record', () => {
  const record = {
    activityName: 'Chemical production',
    referenceProductUnit: 'kg',
    referenceProductAmount: 2,
    kgCo2Eq: 4.5,
    category: 'climate change no LT',
    inventory_category: 'custom',
  };
  const normalized = normalizeEmissionFactor(record);
  assert.equal(normalized.factor, 2.25);
  assert.equal(normalized.kgCo2Eq, 4.5);
  assert.equal(normalized.referenceProductAmount, 2);
  assert.equal(record.factor, undefined);
});

test('maps legacy name, unit and factor fields to the full record shape', () => {
  const legacy = normalizeEmissionFactor({ name: 'Grid power', unit: 'kWh', factor: 0.62, category: 'energy' });
  assert.equal(legacy.activityName, 'Grid power');
  assert.equal(legacy.referenceProductName, 'Grid power');
  assert.equal(legacy.referenceProductUnit, 'kWh');
  assert.equal(legacy.referenceProductAmount, 1);
  assert.equal(legacy.kgCo2Eq, 0.62);
  assert.equal(legacy.factor, 0.62);
  assert.equal(legacy.inventory_category, 'energy');
});

test('distinguishes factors for the same activity in different geographies', () => {
  const base = {
    activityName: 'Electricity generation',
    referenceProductName: 'Electricity',
    referenceProductUnit: 'kWh',
    referenceProductAmount: 1,
    kgCo2Eq: 0.7,
    method: 'EF v1',
    category: 'climate change',
    indicator: 'GWP100',
  };
  assert.equal(sameEmissionFactor(base, { ...base, geography: 'IN' }), false);
  assert.equal(sameEmissionFactor({ ...base, geography: 'IN' }, { ...base, geography: 'IN' }), true);
});

test('duplicate identity preserves distinct activity UUIDs and includes EF metadata', () => {
  const base = {
    activityUuidProductUuid: 'activity-product-1',
    activityName: 'Electricity generation',
    referenceProductName: 'Electricity',
    referenceProductUnit: 'kWh',
    referenceProductAmount: 1,
    kgCo2Eq: 0.7,
    method: 'EF v1',
    category: 'climate change',
    indicator: 'GWP100',
    geography: 'IN',
  };
  assert.equal(sameEmissionFactor(base, { ...base }), true);
  assert.equal(sameEmissionFactor(base, { ...base, activityUuidProductUuid: 'activity-product-2' }), false);
  assert.equal(sameEmissionFactor({ ...base, activityUuidProductUuid: '' }, { ...base, activityUuidProductUuid: '' }), true);
  assert.equal(sameEmissionFactor(base, { ...base, indicator: 'AP' }), false);
  assert.notEqual(emissionFactorKey(base), emissionFactorKey({ ...base, geography: 'GLO' }));
});

test('reads methodology metadata above the Excel table header', () => {
  const records = parseEmissionFactorRows([
    ['Method', 'ReCiPe 2016 v1.03, midpoint (H) no LT'],
    ['Category', 'climate change no LT'],
    ['Indicator', 'global warming potential (GWP100)'],
    ['Activity UUID_Product UUID', 'Activity Name', 'Geography', 'Reference Product Name', 'Reference Product Unit', 'Reference Product Amount', 'kg CO2-Eq'],
    ['uuid-1', 'Chemical production', 'IN', 'Product A', 'kg', 2, 4.5],
  ]);
  assert.deepEqual(records[0], {
    activityUuidProductUuid: 'uuid-1',
    activityName: 'Chemical production',
    geography: 'IN',
    referenceProductName: 'Product A',
    referenceProductUnit: 'kg',
    referenceProductAmount: 2,
    kgCo2Eq: 4.5,
    method: 'ReCiPe 2016 v1.03, midpoint (H) no LT',
    category: 'climate change no LT',
    indicator: 'global warming potential (GWP100)',
  });
});

test('reads flat tabular sheets with metadata columns and defaults a blank reference amount', () => {
  const records = parseEmissionFactorRows([
    ['Method', 'Category', 'Indicator', 'Activity UUID_Product UUID', 'Activity Name', 'Geography', 'Reference Product Name', 'Reference Product Unit', 'Reference Product Amount', 'kg CO2-Eq'],
    ['EF v1', 'climate change', 'GWP100', 'uuid-2', 'Electricity generation', 'IN', 'Electricity', 'kWh', '', 0.7],
  ]);
  assert.equal(records[0].method, 'EF v1');
  assert.equal(records[0].category, 'climate change');
  assert.equal(records[0].referenceProductAmount, 1);
  assert.equal(records[0].kgCo2Eq, 0.7);
});

test('selects the GWP100 no-LT column from LCIA sheets with repeated impact columns', () => {
  const [record] = parseEmissionFactorRows([
    ['', '', '', '', '', 'Method', 'ReCiPe midpoint H no LT', 'ReCiPe midpoint I no LT'],
    ['', '', '', '', '', 'Category', 'climate change no LT', 'climate change no LT'],
    ['', '', '', '', '', 'Indicator', 'global warming potential (GWP100) no LT', 'global warming potential (GWP20) no LT'],
    ['Activity UUID_Product UUID', 'Activity Name', 'Geography', 'Reference Product Name', 'Reference Product Unit', 'Reference Product Amount', 'kg CO2-Eq', 'kg CO2-Eq'],
    ['uuid-3', 'Aircraft production', 'GLO', 'Aircraft', 'unit', 1, 6369647.03119784, 9005971.422877086],
  ]);
  assert.equal(record.kgCo2Eq, 6369647.03119784);
  assert.equal(record.method, 'ReCiPe midpoint H no LT');
  assert.equal(record.category, 'climate change no LT');
  assert.equal(record.indicator, 'global warming potential (GWP100) no LT');
});

test('reports the worksheet row and rejects blank factors or zero reference amounts', () => {
  const headers = ['Activity Name', 'Reference Product Unit', 'Reference Product Amount', 'kg CO2-Eq'];
  assert.throws(
    () => parseEmissionFactorRows([
      headers,
      ['Power production', 'kWh', 0, 0.5],
    ]),
    /Invalid emission-factor row 2: non-zero numeric Reference Product Amount required/,
  );
  assert.throws(
    () => parseEmissionFactorRows([
      headers,
      ['Power production', 'kWh', 1, 0.5],
      [],
      ['Power production', 'kWh', 1, ''],
    ]),
    /Invalid emission-factor row 4: numeric kg CO2-Eq required/,
  );
});

test('preserves signed reference amounts from LCA records', () => {
  const [record] = parseEmissionFactorRows([
    ['Activity Name', 'Reference Product Name', 'Reference Product Unit', 'Reference Product Amount', 'kg CO2-Eq'],
    ['Autoclaved aerated concrete block production', 'Hard coal ash', 'kg', -1, 0],
  ]);
  assert.equal(record.referenceProductAmount, -1);
  assert.equal(record.kgCo2Eq, 0);

  const normalized = normalizeEmissionFactor({ ...record, kgCo2Eq: 6, referenceProductAmount: -2 });
  assert.equal(normalized.factor, -3);
  assert.equal(normalized.referenceProductAmount, -2);
});

test('matches decorated headers and finds the table on a later worksheet', async () => {
  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Notes'], ['Dataset export']]), 'Cover');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Method:', 'Impact method'],
    ['Category:', 'climate change'],
    ['Indicator:', 'GWP100'],
    ['Activity UUID_Product UUID', 'Activity Name\n(process)', 'Geography', 'Reference Product Name', 'Reference Product Unit (unit)', 'Reference Product Amount', 'kg CO₂-Eq / Reference Product Amount'],
    ['id-3', 'Power production', 'GLO', 'Power', 'kWh', 1, 0.5],
  ]), 'Factors');
  const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
  const file = new Blob([bytes]);
  Object.defineProperty(file, 'name', { value: 'sample.xlsx' });
  const records = await parseEmissionFactorFile(file);
  assert.equal(records[0].activityName, 'Power production');
  assert.equal(records[0].kgCo2Eq, 0.5);
  assert.equal(records[0].method, 'Impact method');
});
