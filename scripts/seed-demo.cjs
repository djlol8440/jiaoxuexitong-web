'use strict';
const path=require('node:path');const {Store}=require('../src/store.cjs');
const store=new Store(process.env.DATA_DIR||path.join(__dirname,'..','data'),process.env.INIT_ADMIN_PASSWORD);const admin=store.get("SELECT * FROM users WHERE role='admin' LIMIT 1");
try{store.mutate(admin,'seed-v2',{seed:2},()=>{if(store.get('SELECT 1 FROM students LIMIT 1'))return {skipped:true};for(let i=1;i<=3;i++)store.saveStudent(admin,{code:'DEMO00'+i,name:'测试学生'+['甲','乙','丙'][i-1],className:'测试班'});for(const reward of [{name:'书签一枚',cost:15,stock:20},{name:'学习笔记本',cost:30,stock:10},{name:'自选课外书',cost:80,stock:3}])store.saveReward(admin,reward);return {ok:true};});console.log('样例初始化完成；仅含虚构学生，不覆盖已有名单。');}finally{store.close();}
