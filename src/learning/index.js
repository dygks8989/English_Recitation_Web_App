/**
 * learning 모듈 공개 인터페이스(SRS-SYS-009): 학습 콘텐츠 구성·저장, 단계 실행, 학습 이력.
 * 다른 모듈은 이 파일만 import한다.
 */
export { STEP_TYPES, SETTING_FIELDS, BASE_SETTINGS, getStepType, defaultSettings, normalizeSettings } from './stepTypes.js';
export {
  CONTENT_LIMITS, CONTENT_TYPES, newComposition, newStep, addStep, moveItem, duplicateStep, splitStep, rangeIds,
  contentSentenceIds, validateComposition, hasDuplicateName, draftFrom, duplicateComposition, formatRanges, addQuizItems,
} from './compose.js';
export {
  loadComposition, loadEditable, createContent, saveDraft, commitComposition, deleteContent, duplicateContent,
  listContents, saveProgress, packageProgress, addHistory, listHistory, listAttempts, blankItemId, createAutoContents,
} from './store.js';
export { chunkSentence } from './chunks.js';
export { contentProgress } from './progress.js';
export { AUTO_LIMITS, countWords, balancedCuts, planAuto, autoSteps, autoStepCount, autoCompositions } from './autoBuild.js';
export { StepRunner, WAIT_TICK_MS } from './runner.js';
export { ActivityClock, buildHistoryRecords, buildQuizHistory, IDLE_LIMIT_MS } from './history.js';
export {
  compareTexts, matchRate, tokenize, align, charDistance, isSpellingError, sameKey, sameSpoken, HOMOPHONES, errorSentences, errorRefIndexes,
  blankedSentence, diffJson, CONTRACTIONS, UK_US, FILLERS,
} from './compare.js';
export { EvalSession, groupUnits, recordLimitMs, RECORD_LIMIT_MAX_MS } from './evaluate.js';
export {
  BLANK_LIMITS, BLANK_FORMS, blankTokens, blankAnswer, generateBlanks, blankCandidates, blankTarget, toggleBlank, addSpan,
  blankCorrect, gradeBlanks, blankHint, seededRandom, shuffled, hashString, syncStepBlanks, stepBlanksFor, autoBlanksFor,
} from './blanks.js';
export { tagWords, STOPWORDS } from './pos.js';
export {
  QUIZ_TYPES, QUIZ_LIMITS, QUIZ_RULES, QUIZ_PASS_RATE, quizCandidates, allocate, buildQuizItem, generateQuiz, regenerateQuizItem,
  gradeQuizItem, quizAnswer, nextSentenceClue, manualQuizItem, sentenceWords, shuffleOrder, quizTarget, wordClue,
} from './quiz.js';
export {
  MASTERY_MAX, MASTERY_DONE, REVIEW_INTERVALS, MASTERY_RATES, WEAK_RULES, nextSentenceMastery, nextWordMastery, startOfDay, nextReviewAt, isDue,
  judgeWeak, applySentenceScore, applyWordResult, sessionScores, sessionWordResults, masteryState, replayMastery,
} from './mastery.js';
export { REMINDER_TAG, REMINDER_TIMES, reminderDue, msUntil, reminderStatus, enableReminder, disableReminder, checkReminder, startReminderTimer, setReminderText } from './reminder.js';
export { deleteHistory, selectHistory, historyOverview, listRecordings, deleteRecordings, inPeriod, REVIEW_KEY } from './erase.js';
export { recordWordResults, getMastery, dueWordCount, loadStatSummary, loadResults, rebuildDaily, loadStreak } from './review.js';
export {
  STAT_METHODS, STAT_UNITS, STAT_PRESETS, bucketKey, presetRange, dayRange, filterStatData, aggregateStats, dailyRows, mergeDaily, aggregateDaily, completionRate, resultRows, toCsv, studyStreak,
} from './stats.js';
export {
  PKG_FORMAT, PKG_FORMAT_VERSION, PKG_CHECKS, packageSummary, deletePackage, exportPackage, checkPackage, inspectPackage, importPackage,
  discardImport, remapIds, idMap, packageFileName,
} from './package.js';
export { weakSpots, attemptErrorWords, loadWeakSpots, PRON_WEAK_SCORE } from './weakSpots.js';
export { REVIEW_DEFAULTS, REVIEW_RANGES, reviewOptions, daysBetween, packageReview, smallGroupScopes, groupRates, reciteRate, WRITE_ONLY_FACTOR } from './packageReview.js';
export { EVAL_METHOD, evalSessions, packageRates, packageSeconds, wrongSentences, evalScopes, bigGroupScopes, EVAL_UNITS, evalGroups, loadPackageData, loadHistoryAndContents, packageSummaryStats } from './packageStats.js';
export { buildReadRecord, recordReading, READ_MIN_SECONDS, READ_METHOD } from './readTime.js';
export { growthSummary, levelOf, xpForLevel, dayTotals, XP_RULES, TITLES, QUESTS, BADGES, titleOf } from './growth.js';
