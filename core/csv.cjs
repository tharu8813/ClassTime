'use strict';
function encodeCsv(rows) {
  const cell = value => {
    let text = String(value ?? '').replace(/\0/g, '');
    if (/^\s*[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n');
}
module.exports = { encodeCsv };
