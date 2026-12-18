import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectDetail, evaluateProject, isValidEmissionFactor } from './calculations.js';

test('allows large finite emission factors while rejecting out-of-range values', () => {
  assert.equal(isValidEmissionFactor(19286460241.19669), true);
  assert.equal(isValidEmissionFactor(1e12), true);
  assert.equal(isValidEmissionFactor(1e12 + 1), false);
  assert.equal(isValidEmissionFactor(Number.POSITIVE_INFINITY), false);
});

test('mass allocation matches the original process allocation rule', () => {
  const project = {
    id: 1, name: 'Allocation test', description: '', created_at: '2026-01-01T00:00:00.000Z',
    processes: [{
      id: 1, project_id: 1, name: 'Stage 1', order_index: 1,
      flows: [
        {
          id: 1, process_id: 1, direction: 'input', name: 'Feed', amount: 5, unit: 'kg',
          inventory_id: 1, source_flow_id: null, is_burdened: true,
          is_reference_product: false, is_auto_output: false, include_in_mass_allocation: true,
          inventory: { id: 1, name: 'Feed', unit: 'kg', factor: 2, factor_unit: 'kg CO2-eq/kg', category: 'feedstock' },
        },
        ...[
          { id: 2, amount: 2, include_in_mass_allocation: true },
          { id: 3, amount: 4, include_in_mass_allocation: true },
          { id: 4, amount: 3, include_in_mass_allocation: false },
        ].map((item) => ({
          id: item.id, process_id: 1, direction: 'output', name: `Product ${item.id}`,
          amount: item.amount, unit: 'kg', inventory_id: null, source_flow_id: null,
          is_burdened: false, is_reference_product: false, is_auto_output: false,
          include_in_mass_allocation: item.include_in_mass_allocation, inventory: null,
        })),
      ],
    }],
  };
  const result = buildProjectDetail(project);
  assert.equal(result.total_emission, 10);
  assert.equal(result.processes[0].allocation_base, 6);
  assert.ok(Math.abs(result.processes[0].flows[1].share - 1 / 3) < 1e-12);
  assert.ok(Math.abs(result.processes[0].flows[2].share - 2 / 3) < 1e-12);
  assert.equal(result.processes[0].flows[3].share, 0);
  assert.equal(result.processes[0].flows[3].emission, 0);
});

test('chained inputs carry emissions forward without double-counting the project total', () => {
  const project = {
    id: 2, name: 'Chain test', description: '', created_at: '2026-01-01T00:00:00.000Z',
    processes: [
      {
        id: 1, project_id: 2, name: 'Feed preparation', order_index: 1,
        flows: [
          {
            id: 11, process_id: 1, direction: 'input', name: 'Feed', amount: 5, unit: 'kg',
            inventory_id: 1, source_flow_id: null, is_burdened: true, is_reference_product: false,
            is_auto_output: false, include_in_mass_allocation: true,
            inventory: { id: 1, name: 'Feed', unit: 'kg', factor: 2, factor_unit: 'kg CO2-eq/kg', category: 'feedstock' },
          },
          {
            id: 12, process_id: 1, direction: 'output', name: 'Intermediate', amount: 5, unit: 'kg',
            inventory_id: 2, source_flow_id: null, is_burdened: false, is_reference_product: false,
            is_auto_output: false, include_in_mass_allocation: true,
            inventory: { id: 2, name: 'Intermediate', unit: 'kg', factor: 0, factor_unit: 'kg CO2-eq/kg', category: 'process output' },
          },
        ],
      },
      {
        id: 2, project_id: 2, name: 'Conversion', order_index: 2,
        flows: [
          {
            id: 21, process_id: 2, direction: 'input', name: 'Intermediate', amount: 2, unit: 'kg',
            inventory_id: 2, source_flow_id: 12, is_burdened: true, is_reference_product: false,
            is_auto_output: false, include_in_mass_allocation: true,
            inventory: { id: 2, name: 'Intermediate', unit: 'kg', factor: 0, factor_unit: 'kg CO2-eq/kg', category: 'process output' },
          },
          {
            id: 22, process_id: 2, direction: 'output', name: 'Final product', amount: 2, unit: 'kg',
            inventory_id: 3, source_flow_id: null, is_burdened: false, is_reference_product: true,
            is_auto_output: false, include_in_mass_allocation: true,
            inventory: { id: 3, name: 'Final product', unit: 'kg', factor: 0, factor_unit: 'kg CO2-eq/kg', category: 'process output' },
          },
        ],
      },
    ],
  };
  const calc = evaluateProject(project);
  const result = buildProjectDetail(project, calc);
  assert.equal(result.total_emission, 10);
  assert.equal(result.processes[1].carried_emission, 4);
  assert.equal(result.processes[1].process_emission, 4);
  assert.equal(result.emission_per_reference_unit, 2);
});

test('full-schema emission factors calculate from the reference amount without depletion', () => {
  const factor = {
    id: 8,
    name: 'Product A',
    activityName: 'Chemical production',
    referenceProductName: 'Product A',
    referenceProductUnit: 'kg',
    referenceProductAmount: 2,
    kgCo2Eq: 4.5,
    factor: 2.25,
    factor_unit: 'kg CO2-eq/kg',
    inventory_category: 'custom',
  };
  const project = {
    id: 3,
    processes: [{
      id: 1,
      order_index: 1,
      flows: [{
        id: 31, direction: 'input', amount: 3, unit: 'kg', inventory_id: 8,
        is_burdened: true, is_auto_output: false, inventory: factor,
      }],
    }],
  };
  const result = evaluateProject(project);
  assert.equal(result.flows.get(31).emission, 6.75);
  assert.equal(factor.kgCo2Eq, 4.5);
  assert.equal(factor.factor, 2.25);
});
