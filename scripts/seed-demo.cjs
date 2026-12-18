'use strict';
const fs=require('node:fs'), path=require('node:path');
const root=path.join(__dirname,'..');
const secret=require('../lib/local-secrets');
const students=['测试学生甲','测试学生乙','测试学生丙'].map((name,i)=>({id:'demo_'+(i+1),name,weight:1,class:'测试班'}));
const files={
 '教学数据_公共.json':{students,accounts:{},customAccounts:{}},
 '教学数据_物理.json':{students:students.slice(0,2),homeworks:[],exams:[],boards:[]},
 '教学数据_导师.json':{teachers:{'测试导师':{name:'测试导师',password:secret('teacher')}},students,processRecords:[],communicateRecords:[],familyRecords:[],subjectSyncRecords:[],followups:[],weeklySummaries:[]}
};
for(const [name,data] of Object.entries(files)) { try{fs.writeFileSync(path.join(root,name),JSON.stringify(data,null,2),{flag:'wx'}); console.log('Created '+name);}catch(e){if(e.code!=='EEXIST')throw e; console.log('Kept existing '+name);} }
console.log('仅生成虚构数据；已有文件不会被覆盖。口令位于 .local-secrets.json（不要提交）。');
