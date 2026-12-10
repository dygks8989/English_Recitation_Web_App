/**
 * data 모듈 공개 인터페이스(SRS-SYS-009, SRS-MNT-001). 다른 모듈은 이 파일만 import한다.
 */
export { openDb, closeDb, STORES, DB_VERSION } from './db.js';
export { resetAllData, RESET_BLOCK_MS } from './reset.js';
export { storageStatus, requestPersist, storageLevel, STORAGE_WARN } from './storage.js';
export { transaction, get, getAll, put, newId, now, KeyedError } from './repository.js';
export { AutoSaver, flushAll, installLifecycleFlush } from './autosave.js';
export { loadSettings, getSetting, setSetting, resetGroup, onSettingChange, DEFAULTS, GROUPS } from './settings.js';
export { promisify } from './db.js';
export {
  saveFile, readFile, deleteFile, opfsAvailable, FILE_DIRS, RECORDING_RETENTION, RECORDING_DAYS, recordingsToDelete, applyRecordingRetention, opfsRead, opfsWrite, opfsRemove,
} from './files.js';
export {
  createBackup, inspectBackup, restoreBackup, checkBackupFile, cleanupBackupTemp, backupOverdueDays, backupFileName,
  BACKUP_REMIND_DAYS, BACKUP_STORES, APP_VERSION, isSecretSetting,
} from './backup.js';
export { ZIP_LIMITS, checkZipEntries, safeEntryName, ZipWriter, openZipBlob, ZipError as ArchiveError, sha256Hex as bytesSha256 } from './zip.js';
export { log, logCount, exportLogs, trimLogs, LOG_MAX, LOG_LEVELS, sanitizeMeta, scrubText, makeLogEntry, trimUpTo, registerRedaction } from './log.js';
export { addApiUsage, getApiUsage, listApiUsage, usageLevel, checkQuota, yearMonth, nextMonthStart, USAGE_WARN } from './apiUsage.js';
export { saveSecret, readSecret, secretInfo, deleteSecret, encryptWith, decryptWith, generateMasterKey, last4 } from './secrets.js';
export { listAllCategories, categoryMap, addCustomCategory, renameCategory, deleteCategory, categoryUsage, resolveCategoriesInTx,
  PRESET_CATEGORIES, CATEGORY_GROUPS, CATEGORY_LIMITS, categoryNameKey } from './categories.js';
