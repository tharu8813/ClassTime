// @ts-check
'use strict';
/** @typedef {'java'|'python'|'csharp'|'c'|'cpp'} RuntimeLanguage */
/** @typedef {'console'|'method'|'junit'|'unittest'} BatchTestType */
/** @type {Readonly<Record<RuntimeLanguage, readonly BatchTestType[]>>} */
const TEST_TYPES = Object.freeze({
  java: Object.freeze(/** @type {BatchTestType[]} */ (['console', 'method', 'junit'])),
  python: Object.freeze(/** @type {BatchTestType[]} */ (['console', 'method', 'unittest'])),
  csharp: Object.freeze(/** @type {BatchTestType[]} */ (['console', 'method'])),
  c: Object.freeze(/** @type {BatchTestType[]} */ (['console'])),
  cpp: Object.freeze(/** @type {BatchTestType[]} */ (['console']))
});
/** @param {unknown} language @returns {language is RuntimeLanguage} */
function supportsLanguage(language) {
  return typeof language === 'string' && Object.hasOwn(TEST_TYPES, language);
}
/** @param {unknown} language @param {unknown} type */
function supportsBatchTest(language, type) {
  return supportsLanguage(language) && TEST_TYPES[language].some(test => test === type);
}
module.exports = { supportsLanguage, supportsBatchTest };
