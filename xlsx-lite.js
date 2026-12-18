/**
 * xlsx-lite.js —— 零依赖生成 .xlsx（支持多工作表）
 *
 * 为什么不引第三方库：本机/新电脑都是「拷贝文件夹即跑」的部署方式，
 * 多一个 node_modules 就多一份迁移负担，所以这里用手写的最小 OOXML + ZIP(store)。
 *
 * 用法：
 *   const XLSX = require('./xlsx-lite.js');
 *   XLSX.writeFile('out.xlsx', [
 *     {
 *       name: '成绩明细',                 // 工作表名（<=31 字符，不含 []:*?/\）
 *       columns: [ { title:'姓名', width:10 }, { title:'得分', width:8 } ],
 *       rows: [ ['张三', 88], ['李四', null] ],   // null/'' 写为空单元格
 *     },
 *   ]);
 *
 * 单元格类型：number 写数值格，其余写内联文本格。
 * 表头统一加粗 + 浅蓝底纹，并冻结首行 + 开启自动筛选。
 */
'use strict';
const fs = require('fs');
const path = require('path');

/* ---------------- 基础工具 ---------------- */

/** 列序号(1-based) -> A / B / ... / AA */
function colName(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** XML 转义，并剔除 Excel 不接受的控制字符 */
function escXml(v) {
  return String(v)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/* ---------------- CRC32 + ZIP(store) ---------------- */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xFF];
  return (c ^ -1) >>> 0;
}

/** 把若干 { name, data } 打成一个 zip（不压缩，store 模式） */
function zipStore(files) {
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

  const locals = [];
  const centrals = [];
  let offset = 0;

  files.forEach((f) => {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
    const crc = crc32(data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);   // local file header signature
    lh.writeUInt16LE(20, 4);           // version needed
    lh.writeUInt16LE(0x0800, 6);       // flags: 文件名 UTF-8
    lh.writeUInt16LE(0, 8);            // method: store
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); // compressed size
    lh.writeUInt32LE(data.length, 22); // uncompressed size
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);           // extra len
    locals.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);   // central directory signature
    ch.writeUInt16LE(20, 4);           // version made by
    ch.writeUInt16LE(20, 6);           // version needed
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);           // extra len
    ch.writeUInt16LE(0, 32);           // comment len
    ch.writeUInt16LE(0, 34);           // disk number start
    ch.writeUInt16LE(0, 36);           // internal attrs
    ch.writeUInt32LE(0, 38);           // external attrs
    ch.writeUInt32LE(offset, 42);      // relative offset of local header
    centrals.push(ch, nameBuf);

    offset += 30 + nameBuf.length + data.length;
  });

  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([Buffer.concat(locals), cdBuf, eocd]);
}

/* ---------------- OOXML 零件 ---------------- */

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function contentTypes(sheetCount) {
  let x = XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">';
  x += '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>';
  x += '<Default Extension="xml" ContentType="application/xml"/>';
  x += '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
  x += '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
  for (let i = 1; i <= sheetCount; i++) {
    x += `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
  }
  x += '</Types>';
  return x;
}

const ROOT_RELS = XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
  + '</Relationships>';

function workbookXml(sheets) {
  let x = XML_HEAD + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>';
  sheets.forEach((s, i) => {
    x += `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`;
  });
  x += '</sheets></workbook>';
  return x;
}

function workbookRels(sheetCount) {
  let x = XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
  for (let i = 1; i <= sheetCount; i++) {
    x += `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`;
  }
  x += `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  x += '</Relationships>';
  return x;
}

/** 最小样式表：0=常规，1=表头（加粗 + 浅蓝底纹） */
const STYLES = XML_HEAD + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<fonts count="2">'
  + '<font><sz val="11"/><name val="\u7B49\u7EBF"/></font>'
  + '<font><b/><sz val="11"/><name val="\u7B49\u7EBF"/></font>'
  + '</fonts>'
  + '<fills count="3">'
  + '<fill><patternFill patternType="none"/></fill>'
  + '<fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F1"/><bgColor indexed="64"/></patternFill></fill>'
  + '</fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="2">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
  + '</cellXfs>'
  + '<cellStyles count="1"><cellStyle name="\u5E38\u89C4" xfId="0" builtinId="0"/></cellStyles>'
  + '</styleSheet>';

function sheetXml(sheet) {
  const cols = sheet.columns || [];
  const rows = sheet.rows || [];
  let x = XML_HEAD + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';

  // 冻结首行
  x += '<sheetViews><sheetView workbookViewId="0">'
    + '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    + '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>'
    + '</sheetView></sheetViews>';
  x += '<sheetFormatPr defaultRowHeight="18"/>';

  if (cols.length) {
    x += '<cols>';
    cols.forEach((c, i) => {
      x += `<col min="${i + 1}" max="${i + 1}" width="${Number(c.width) || 10}" customWidth="1"/>`;
    });
    x += '</cols>';
  }

  x += '<sheetData>';
  x += '<row r="1" ht="24" customHeight="1">';
  cols.forEach((c, i) => {
    x += `<c r="${colName(i + 1)}1" s="1" t="inlineStr"><is><t xml:space="preserve">${escXml(c.title)}</t></is></c>`;
  });
  x += '</row>';

  rows.forEach((row, ri) => {
    const r = ri + 2;
    x += `<row r="${r}">`;
    cols.forEach((c, i) => {
      const v = row[i];
      if (v === null || v === undefined || v === '') return;
      const ref = colName(i + 1) + r;
      if (typeof v === 'number' && Number.isFinite(v)) {
        x += `<c r="${ref}"><v>${v}</v></c>`;
      } else {
        x += `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escXml(v)}</t></is></c>`;
      }
    });
    x += '</row>';
  });
  x += '</sheetData>';

  if (cols.length && rows.length) {
    x += `<autoFilter ref="A1:${colName(cols.length)}1"/>`;
  }
  x += '</worksheet>';
  return x;
}

/* ---------------- 对外接口 ---------------- */

/**
 * 生成 xlsx 二进制内容
 * @param {Array<{name:string, columns:Array<{title:string,width:number}>, rows:Array<Array>}>} sheets
 * @returns {Buffer}
 */
function build(sheets) {
  if (!sheets || !sheets.length) throw new Error('至少需要一张工作表');
  const files = [];
  files.push({ name: '[Content_Types].xml', data: Buffer.from(contentTypes(sheets.length), 'utf8') });
  files.push({ name: '_rels/.rels', data: Buffer.from(ROOT_RELS, 'utf8') });
  files.push({ name: 'xl/workbook.xml', data: Buffer.from(workbookXml(sheets), 'utf8') });
  files.push({ name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels(sheets.length), 'utf8') });
  files.push({ name: 'xl/styles.xml', data: Buffer.from(STYLES, 'utf8') });
  sheets.forEach((s, i) => {
    files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(sheetXml(s), 'utf8') });
  });
  return zipStore(files);
}

/**
 * 直接写文件
 * @param {string} file 绝对路径
 * @param {Array} sheets
 */
function writeFile(file, sheets) {
  const dir = path.dirname(file);
  if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, build(sheets));
  return file;
}

module.exports = { build, writeFile, colName, escXml };
