import { matchArchiveUnits } from '../shared/archive.js';
import { applyUnitTranslation } from './apply.js';

/**
 * Apply archived translations to the units collected from the current page.
 * Only exact source matches are considered; a broken entry is skipped without
 * affecting the rest of the page.
 */
export function applyArchiveTranslations(doc, units, archive, htmlLang) {
  const records = [];
  const appliedEntries = [];

  for (const { unit, translated } of matchArchiveUnits(units, archive)) {
    try {
      const record = applyUnitTranslation(doc, unit, translated, htmlLang);
      records.push(record);
      appliedEntries.push({ source: unit.source, translated });
    } catch (error) {
      console.warn('[NativeRead] 跳过无法应用的归档译文：', error);
    }
  }

  const applied = records.length;
  const totalUnits = Array.isArray(units) ? units.length : 0;
  return {
    records,
    appliedEntries,
    applied,
    missed: totalUnits - applied,
  };
}
