'use strict';
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite');
const source=process.argv[2],confirm=process.argv[3];const dir=process.env.DATA_DIR||path.join(__dirname,'..','data');
if(!source||confirm!=='--confirm-replace')throw Error('用法：node scripts/restore.cjs 备份.sqlite --confirm-replace（先停止服务）');
if(fs.existsSync(path.join(dir,'server.lock')))throw Error('请先停止服务，再恢复备份');
const check=new DatabaseSync(path.resolve(source),{readOnly:true});try{
 if(check.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||check.prepare('PRAGMA foreign_key_check').all().length)throw Error('备份校验失败');
 for(const table of ['users','students','records','ledger','redemptions','settings','materials','rewards','requests','audit'])if(!check.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))throw Error('不是统一版教学系统备份');
 if(!check.prepare("SELECT 1 FROM users WHERE role='admin' AND active=1").get())throw Error('备份缺少可用管理员');
}finally{check.close();}
fs.mkdirSync(dir,{recursive:true});const dest=path.join(dir,'school.sqlite');if(path.resolve(source)===path.resolve(dest))throw Error('不能从当前数据库恢复自身');
if(fs.existsSync(dest)){const old=new DatabaseSync(dest);try{old.prepare('VACUUM INTO ?').run(path.join(dir,'before-restore-'+Date.now()+'.sqlite'));old.exec('PRAGMA wal_checkpoint(TRUNCATE)');}finally{old.close();}}
const temp=dest+'.restore';fs.rmSync(temp,{force:true});const src=new DatabaseSync(path.resolve(source),{readOnly:true});try{src.prepare('VACUUM INTO ?').run(temp);}finally{src.close();}for(const suffix of ['-wal','-shm'])fs.rmSync(dest+suffix,{force:true});fs.renameSync(temp,dest);console.log('恢复完成；已保留替换前数据库备份。');
