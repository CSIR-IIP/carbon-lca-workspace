import { parseEmissionFactorData } from './efInventoryParser.js';

self.addEventListener('message', async ({ data }) => {
  try {
    const records = await parseEmissionFactorData(data.buffer, data.filename);
    self.postMessage({ records });
  } catch (error) {
    self.postMessage({ error: error.message || 'The workbook could not be parsed.' });
  }
});
