// src/lib/unmarkWords.js
//
// TEST TOOL, never loaded by the app (5.12.314): a screen's source with the UK and US word marks taken
// out, so a test that reads a sentence in the source still reads the sentence a UK venue sees.
//   {activeWord('colour')}  colour      activeText('a [[colour]]')  'a colour'
export const unmarkWords = (src) => String(src)
  .replace(/\$\{activeWord\('([^']*)'\)\}/g, '$1')
  .replace(/(?:\{' '\})?\{activeWord\('([^']*)'\)\}(?:\{' '\})?/g, '$1')
  .replace(/=\{activeText\((["'])((?:(?!\1)[^\\]|\\.)*)\1\)\}/g, (_, q, t) => `="${t}"`)
  .replace(/activeText\((["'`])((?:(?!\1)[^\\]|\\.)*)\1\)/g, '$1$2$1')
  .replace(/get (\w+)\(\) \{ return (["'`])((?:(?!\2)[^\\]|\\.)*)\2; \}/g, '$1: $2$3$2')
  .replace(/\[\[([^[\]\n]+)\]\]/g, '$1');
