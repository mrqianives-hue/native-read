export const ARCHIVE_SCHEMA_VERSION = 1;

const MAX_TITLE_LENGTH = 180;

export function pageKeyFromUrl(url) {
  if (typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return '';
  }
}

export function makeArchiveId(pageKey, targetLanguage) {
  return `${pageKey}\u0000${targetLanguage}`;
}

export function normalizeArchiveEntries(entries) {
  if (!Array.isArray(entries)) return [];
  const order = [];
  const bySource = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const { source, translated } = entry;
    if (typeof source !== 'string' || !source) continue;
    if (typeof translated !== 'string') continue;
    const cleaned = translated.trim();
    if (!cleaned) continue;
    if (!bySource.has(source)) order.push(source);
    bySource.set(source, cleaned);
  }
  return order.map((source) => ({ source, translated: bySource.get(source) }));
}

export function buildArchiveRecord(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { pageKey, title, targetLanguage, style, entries, savedAt } = input;
  const key = pageKeyFromUrl(pageKey);
  if (!key || key !== pageKey) return null;
  if (typeof targetLanguage !== 'string' || !targetLanguage.trim()) return null;
  const language = targetLanguage.trim();
  const normalizedEntries = normalizeArchiveEntries(entries);
  if (normalizedEntries.length === 0) return null;

  const cleanTitle = typeof title === 'string' ? title.trim().slice(0, MAX_TITLE_LENGTH) : '';
  const cleanStyle = typeof style === 'string' ? style.trim() : '';
  const timestamp = Number.isFinite(savedAt) ? savedAt : Date.now();

  return {
    schemaVersion: ARCHIVE_SCHEMA_VERSION,
    id: makeArchiveId(pageKey, language),
    pageKey,
    url: pageKey,
    title: cleanTitle,
    targetLanguage: language,
    style: cleanStyle,
    savedAt: timestamp,
    entries: normalizedEntries,
  };
}

export function isValidArchive(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.schemaVersion !== ARCHIVE_SCHEMA_VERSION) return false;
  if (typeof value.pageKey !== 'string' || !value.pageKey) return false;
  if (pageKeyFromUrl(value.pageKey) !== value.pageKey) return false;
  if (typeof value.targetLanguage !== 'string' || !value.targetLanguage.trim()) return false;
  if (value.id !== makeArchiveId(value.pageKey, value.targetLanguage)) return false;
  if (value.url !== value.pageKey) return false;
  if (typeof value.title !== 'string') return false;
  if (typeof value.style !== 'string') return false;
  if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt)) return false;
  if (!Array.isArray(value.entries) || value.entries.length === 0) return false;

  return value.entries.every(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      typeof entry.source === 'string' &&
      entry.source.length > 0 &&
      typeof entry.translated === 'string' &&
      entry.translated.trim().length > 0,
  );
}

export function getArchiveEntryMap(archive) {
  const map = new Map();
  if (!isValidArchive(archive)) return map;
  for (const entry of archive.entries) {
    map.set(entry.source, entry.translated);
  }
  return map;
}

export function matchArchiveUnits(units, archive) {
  const bySource = getArchiveEntryMap(archive);
  if (!Array.isArray(units) || bySource.size === 0) return [];
  const matches = [];
  for (const unit of units) {
    if (!unit || typeof unit.source !== 'string') continue;
    if (!bySource.has(unit.source)) continue;
    matches.push({ unit, translated: bySource.get(unit.source) });
  }
  return matches;
}

export function summarizeArchive(archive) {
  if (!isValidArchive(archive)) return null;
  return {
    id: archive.id,
    title: archive.title,
    url: archive.url,
    targetLanguage: archive.targetLanguage,
    style: archive.style,
    savedAt: archive.savedAt,
    entryCount: archive.entries.length,
  };
}
