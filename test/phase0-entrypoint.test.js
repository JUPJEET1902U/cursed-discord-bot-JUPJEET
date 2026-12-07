'use strict'
// Exercise the real entrypoint with a fake Discord gateway, database, and HTTP listener.
// No production modules or credentials are loaded by the harness.
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');const {EventEmitter}=require('node:events');
const {registerEvent}=require('../handlers/eventLoader');const {createDeliveryGate}=require('../utils/deliveryGate');
const source=fs.readFileSync(path.join(__dirname,'../index.js'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function boot({mongoFails=false,prefixFails=false,mongo=true}={}){
    const calls=[];const fakeProcess=new EventEmitter();fakeProcess.env={BOT_TOKEN:'test-only',NODE_ENV:'production',...(mongo?{MONGO_URI:'mongodb://mock.invalid'}:{})};fakeProcess.exit=code=>calls.push('exit:'+code);
    let client;
    const events=Object.fromEntries(['ClientReady','GuildCreate','GuildMemberAdd','VoiceStateUpdate','InteractionCreate','MessageCreate'].map(x=>[x,x]));
    class Client extends EventEmitter{constructor(){super();client=this;} async login(){calls.push('login')} destroy(){calls.push('destroy')}}
    const logger={child:()=>({debug(){},info(){},warn(){},error(){}})};
    const state={readyState:0,async close(){calls.push('mongo-close');this.readyState=0;}};
    const mods={
      'discord.js':{Client,Events:events,GatewayIntentBits:{}}, 'dotenv/config':{},
      'mongoose':{connection:state,async connect(){calls.push('mongo');if(mongoFails)throw Error('mock connection failure');state.readyState=1}},
      './handlers/eventLoader':{registerEvent}, './utils/deliveryGate':{createDeliveryGate}, './utils/logger':logger,
      './handlers/commandLoader':{loadCommands:()=>[],async dispatchCommand(){calls.push('dispatch');return true}},
      './commands/moderation':{async handleInteraction(){calls.push('slash')},async handlePrefixCommand(){calls.push('prefix');if(prefixFails)throw Error('mock prefix failure');return false}},
      './webhook':{setClient(){calls.push('set-client')},startWebhookServer(){calls.push('http-start')},async stopWebhookServer(){calls.push('http-stop')}},
      './utils/serverConfig':{getServerConfig:()=>({config:{}}),isChannelAllowed:()=>true},
      './utils/dashboardControl':{normalizeControlConfig:()=>({disabledModules:[],moderationCommandsEnabled:true}),isCommandEnabled:()=>true},
      './utils/automod':{async runAutoMod(){calls.push('automod');return false}},
      './utils/sanitizer':{sanitizeName:x=>x}, './utils/mentionSanitizer':{async replySafe(){calls.push('reply')}},
      './utils/activityTracker':{async trackMessage(){calls.push('track-message')},async trackCommand(){calls.push('track-command')}},
    };
    vm.runInNewContext(source,{require(name){return mods[name]??{}},process:fakeProcess,console:{log(){},warn(){},error(){}},setTimeout,clearTimeout,setInterval,clearInterval},{filename:'index.js'});
    return {calls,client,events,fakeProcess};
}
function message(id){return {id,author:{id:'100',username:'test',bot:false},guild:{id:'200'},channel:{id:'300'}}}
function interaction(id){return {id,commandName:'ban',guildId:'200',inGuild:()=>true,isChatInputCommand:()=>true}}
test('real entrypoint waits for database, registers one handler per event, and suppresses repeated deliveries',async()=>{
 const b=boot();await tick();assert.deepEqual(b.calls,['mongo','set-client','http-start','login']);
 for(const event of Object.values(b.events))assert.equal(b.client.listenerCount(event),1);
 b.client.emit(b.events.MessageCreate,message('1'));b.client.emit(b.events.MessageCreate,message('1'));b.client.emit(b.events.InteractionCreate,interaction('2'));b.client.emit(b.events.InteractionCreate,interaction('2'));await tick();
 assert.equal(b.calls.filter(x=>x==='dispatch').length,1);assert.equal(b.calls.filter(x=>x==='slash').length,1);assert.equal(b.calls.filter(x=>x==='automod').length,1);
 b.client.emit(b.events.MessageCreate,message('1'));await tick();assert.equal(b.calls.filter(x=>x==='dispatch').length,1);
});
test('real entrypoint fails closed when database is unavailable or absent in production',async()=>{
 for(const options of [{mongoFails:true},{mongo:false}]){const b=boot(options);await tick();assert.ok(!b.calls.includes('login'));assert.ok(!b.calls.includes('http-start'));assert.ok(b.calls.includes('exit:1'));}
});
test('real entrypoint does not fall through after a prefix handler throws',async()=>{
 const b=boot({prefixFails:true});await tick();b.client.emit(b.events.MessageCreate,message('1'));await tick();assert.ok(b.calls.includes('reply'));assert.ok(!b.calls.includes('dispatch'));
});
test('real entrypoint shutdown is idempotent and closes HTTP and Mongo',async()=>{
 const b=boot();await tick();b.fakeProcess.emit('SIGTERM');b.fakeProcess.emit('SIGINT');await tick();for(const event of ['destroy','http-stop','mongo-close','exit:0'])assert.equal(b.calls.filter(x=>x===event).length,1);
});
