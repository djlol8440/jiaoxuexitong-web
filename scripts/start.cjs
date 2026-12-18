'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
require('../lib/local-secrets')('admin');
const root = path.join(__dirname, '..');
const children = ['积分中心/points-server.js','积分兑换系统/server.js','server.js'].map(file => spawn(process.execPath,[path.join(root,file)],{cwd:root,stdio:'inherit',windowsHide:true}));
let stopping = false;
function stop(code) { if(stopping) return; stopping=true; for(const child of children) child.kill(); process.exitCode=code; }
for(const child of children) { child.on('error', e => { console.error(e.message); stop(1); }); child.on('exit', code => { if(!stopping) stop(code || 1); }); }
process.on('SIGINT',()=>stop(0)); process.on('SIGTERM',()=>stop(0));
console.log('网页入口 http://127.0.0.1:8765 | 积分中心 :8787 | 兑换 :3000');
