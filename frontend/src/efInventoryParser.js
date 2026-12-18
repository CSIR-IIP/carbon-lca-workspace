const loadXLSX = () => import('xlsx');
const normalizeHeader = (value) => String(value ?? '').replace(/^\uFEFF/, '').replace(/[₂]/g, '2').trim().toLowerCase().replace(/\s+/g, ' ');

function headerField(value) {
  const compact = normalizeHeader(value).replace(/[^a-z0-9]/g, '');
  if (compact === 'method' || compact.startsWith('methodology')) return 'method';
  if (compact === 'category' || compact.startsWith('impactcategory')) return 'category';
  if (compact === 'indicator' || compact.startsWith('impactindicator')) return 'indicator';
  if (compact.includes('activityuuid') && compact.includes('productuuid')) return 'activityUuidProductUuid';
  if (compact === 'activity' || compact.startsWith('activityname') || compact.startsWith('activityprocessname')) return 'activityName';
  if (compact === 'geography' || compact.startsWith('geography')) return 'geography';
  if (compact.startsWith('referenceproductname') || compact.startsWith('refproductname')) return 'referenceProductName';
  if (compact.startsWith('referenceproductunit') || compact.startsWith('refproductunit')) return 'referenceProductUnit';
  if (compact.startsWith('referenceproductamount') || compact.startsWith('refproductamount')) return 'referenceProductAmount';
  if (compact.includes('kgco2eq') || compact === 'emissionfactor') return 'kgCo2Eq';
  return null;
}

function headerIndexFor(rows) {
  return rows.findIndex((row) => {
    const fields = (row || []).map(headerField);
    return fields.includes('activityName') && fields.includes('kgCo2Eq');
  });
}

function factorColumnIndex(headers, columnMetadataRows) {
  const candidates = headers.flatMap((key, index) => key === 'kgCo2Eq' ? [index] : []);
  if (candidates.length <= 1) return candidates[0];

  const indicators = columnMetadataRows.indicator;
  const gwp100 = candidates.filter((index) => {
    const indicator = String(indicators?.[index] ?? '');
    return /\bgwp\s*100(?!\d)/i.test(indicator);
  });
  const gwp100WithoutLt = gwp100.filter((index) => /\bno[\s-]*lt\b/i.test(String(indicators[index])));
  const preferred = gwp100WithoutLt.length ? gwp100WithoutLt : gwp100;
  if (preferred.length === 1) return preferred[0];
  if (preferred.length > 1) {
    throw new Error('Multiple kg CO2-Eq columns use GWP100. Keep only the intended GWP100 column and try again.');
  }
  throw new Error('Multiple kg CO2-Eq columns found. Keep only the intended GWP100 column and try again.');
}

export function parseEmissionFactorRows(rows) {
  const metadata = {};
  const columnMetadataRows = {};
  const headerIndex = headerIndexFor(rows);
  if (headerIndex < 0) throw new Error('No emission-factor table header row was found.');
  let headers = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] || [];
    for (let column = 0; column < row.length; column += 1) {
      const cell = String(row[column] ?? '').trim();
      const inlineMetadata = cell.match(/^(method|category|indicator)\s*:\s*(.+)$/i);
      if (index < headerIndex && inlineMetadata) {
        metadata[inlineMetadata[1].toLowerCase()] = inlineMetadata[2].trim();
      }
      const key = headerField(cell.replace(/:$/, ''));
      if (index < headerIndex && ['method', 'category', 'indicator'].includes(key) && row[column + 1] != null) {
        metadata[key] = String(row[column + 1]).trim();
        const values = row.slice(column + 1).filter((value) => String(value ?? '').trim());
        if (values.length > 1) columnMetadataRows[key] = row;
      }
    }
    if (index === headerIndex) headers = row.map(headerField);
  }

  const factorColumn = factorColumnIndex(headers, columnMetadataRows);
  for (const key of ['method', 'category', 'indicator']) {
    const value = columnMetadataRows[key]?.[factorColumn];
    if (String(value ?? '').trim()) metadata[key] = String(value).trim();
  }

  const records = [];
  for (let rowIndex = headerIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row?.some((cell) => String(cell ?? '').trim())) continue;
    const record = {};
    headers.forEach((key, index) => {
      if (key && (key !== 'kgCo2Eq' || index === factorColumn)) record[key] = row[index] ?? '';
    });
    for (const key of ['method', 'category', 'indicator']) {
      if (!String(record[key] ?? '').trim() && metadata[key]) record[key] = metadata[key];
    }
    const amountIsBlank = !String(record.referenceProductAmount ?? '').trim();
    const kgCo2EqIsBlank = !String(record.kgCo2Eq ?? '').trim();
    record.referenceProductAmount = amountIsBlank ? 1 : Number(record.referenceProductAmount);
    record.kgCo2Eq = kgCo2EqIsBlank ? Number.NaN : Number(record.kgCo2Eq);
    const invalidFields = [];
    if (!String(record.activityName || '').trim()) invalidFields.push('Activity Name');
    if (!String(record.referenceProductUnit || '').trim()) invalidFields.push('Reference Product Unit');
    if (!Number.isFinite(record.referenceProductAmount) || record.referenceProductAmount === 0) {
      invalidFields.push('non-zero numeric Reference Product Amount');
    }
    if (!Number.isFinite(record.kgCo2Eq)) invalidFields.push('numeric kg CO2-Eq');
    if (invalidFields.length
        || !Number.isFinite(record.kgCo2Eq / record.referenceProductAmount)) {
      throw new Error(`Invalid emission-factor row ${rowIndex + 1}: ${invalidFields.join(', ') || 'valid emission-factor values'} required.`);
    }
    records.push(record);
  }
  if (!records.length) throw new Error('The workbook contains no emission-factor records.');
  return records;
}

export async function parseEmissionFactorData(data, filename) {
  const extension = filename.split('.').pop()?.toLowerCase();
  if (!['xlsx', 'xls', 'csv'].includes(extension)) throw new Error('Choose an .xlsx, .xls or .csv file.');
  const XLSX = await loadXLSX();
  const workbook = XLSX.read(data, { type: 'array', cellDates: false });
  if (!workbook.SheetNames.length) throw new Error('The selected workbook has no worksheets.');
  const worksheets = workbook.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' }),
  }));
  const candidates = worksheets.filter(({ rows }) => headerIndexFor(rows) >= 0);
  if (!candidates.length) {
    const preview = worksheets.map(({ name, rows }) => {
      const sample = rows.slice(0, 8).flat().filter((cell) => String(cell ?? '').trim()).slice(0, 12).join(' | ');
      return `${name}: ${sample || '(empty)'}`;
    }).join('; ');
    throw new Error(`No emission-factor table header row was found in the workbook. Checked worksheets: ${preview}`);
  }
  const errors = [];
  for (const { name, rows } of candidates) {
    try { return parseEmissionFactorRows(rows); }
    catch (error) { errors.push(`${name}: ${error.message}`); }
  }
  throw new Error(`Could not import an emission-factor table. ${errors.join('; ')}`);
}
