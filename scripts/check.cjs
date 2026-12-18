'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const root=path.join(__dirname,'..'); let count=0;
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.name==='.git'||e.name==='node_modules')continue;const file=path.join(dir,e.name);if(e.isDirectory())walk(file);else if(/\.(js|cjs)$/.test(file)){const r=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});if(r.status)throw Error(r.stderr);count++;}else if(file.endsWith('.html')){const text=fs.readFileSync(file,'utf8');for(const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){if(/src=|application\/json|type=["']module/.test(m[1]))continue;new vm.Script(m[2],{filename:file});count++;}}}}
walk(root);console.log('Syntax checks passed: '+count);
