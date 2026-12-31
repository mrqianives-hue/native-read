import { MSG } from '../shared/protocol.js';
import {
  buildArchiveRecord,
  isValidArchive,
  makeArchiveId,
  pageKeyFromUrl,
  summarizeArchive,
} from '../shared/archive.js';
import { publicPrefs } from '../shared/settings.js';

function invalid(message) {
  return { ok: false, error: { code: 'INVALID_REQUEST', message } };
}

export async function handleArchiveMessage(
  message,
  { store, loadSettings, now = () => Date.now() },
) {
  const type = message?.type;

  switch (type) {
    case MSG.ARCHIVE_GET: {
      const pageKey = typeof message.pageKey === 'string' ? message.pageKey : '';
      if (!pageKey) return invalid('缺少页面地址。');
      if (pageKeyFromUrl(pageKey) !== pageKey) return invalid('页面地址无效。');
      const prefs = publicPrefs(await loadSettings());
      const record = await store.get(makeArchiveId(pageKey, prefs.targetLanguage));
      return { ok: true, archive: isValidArchive(record) ? record : null, prefs };
    }
    case MSG.ARCHIVE_PUT: {
      const record = buildArchiveRecord({
        pageKey: message.pageKey,
        title: message.title,
        targetLanguage: message.targetLanguage,
        style: message.style,
        entries: message.entries,
        savedAt: now(),
      });
      if (!record) return invalid('没有可归档的译文。');
      await store.put(record);
      return { ok: true, archive: summarizeArchive(record) };
    }
    case MSG.ARCHIVE_DELETE: {
      const id = typeof message.id === 'string' ? message.id : '';
      if (!id) return invalid('缺少归档编号。');
      await store.remove(id);
      return { ok: true };
    }
    case MSG.ARCHIVE_LIST: {
      const records = await store.list();
      const archives = (Array.isArray(records) ? records : [])
        .map((record) => summarizeArchive(record))
        .filter(Boolean)
        .sort((a, b) => b.savedAt - a.savedAt);
      return { ok: true, archives };
    }
    default:
      return null;
  }
}
