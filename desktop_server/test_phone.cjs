// Exercise the shipped handlers against fake phone storage and HTTP responses.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../www/js', file),'utf8');
const cfg = read('cfg.js'), net = read('network.js');
const source = cfg.slice(cfg.indexOf('function buildWakeUrl'), cfg.indexOf('function constructLocalUrl'))
    + net.slice(net.indexOf('// Bojro Dev Power controls'));
function phone() {
    const calls = [], messages = [], storage = new Map();
    const elements = {};
    const ctx = {
        window:{}, URL, AbortController, setTimeout, clearTimeout,
        document:{ getElementById: id => elements[id] },
        connectionConfig:{baseIp:'192.0.2.1:7860',portWake:5000},
        localStorage:{ getItem:k => storage.get(k), setItem:(k,v) => storage.set(k,v) },
        Toast:{show:({text})=>messages.push(text)},
        fetch:async (url,options)=>{
            calls.push({url,...options});
            return {ok:true,status:200,json:async()=>ctx.reply};
        },
        calls,messages,elements,storage
    };
    vm.runInNewContext(source,ctx);
    return ctx;
}
test('Wake uses its own port and checks results',async()=>{
    const p=phone();
    p.reply={version:7,status:'stopped_all',results:{Forge:'STOPPED',ComfyUI:'disabled','LM Studio':'STOPPED'}};
    await p.window.sendStopSignal();
    assert.equal(p.calls[0].url,'http://192.0.2.1:5000/power/off');
    assert.equal(p.calls[0].method,'POST');
    assert.equal(p.messages.at(-1),'Forge, LM Studio stopped.');
    p.reply.results['LM Studio']='API OFF';
    await p.window.sendStopSignal();
    assert.match(p.messages.at(-1),/did not confirm/);
});
test('Remote-only configuration goes directly to the configured Wake URL',async()=>{
    const p=phone();
    Object.assign(p.connectionConfig,{baseIp:'',isRemote:true,extWake:'https://example.org/dev/'});
    p.storage.set('bojro_power_ip','http://192.0.2.9');
    p.reply={version:7,status:'lm_stopped',results:{'LM Studio':'STOPPED'}};
    await p.window.sendServiceSignal('lm','off');
    assert.equal(p.calls.length,1);
    assert.equal(p.calls[0].url,'https://example.org/dev/power/lm/off');
    assert.equal(p.calls[0].headers,undefined);
    assert.equal(p.calls[0].redirect,'error');
    assert.equal(p.messages.at(-1),'LM Studio stopped.');
    p.connectionConfig.extWake='http://example.org/dev';
    await p.window.sendPowerSignal();
    assert.equal(p.calls.length,1);
    p.fetch=async()=>({status:401,ok:false,json:async()=>({})});
    p.connectionConfig.extWake='https://example.org/dev';
    await p.window.sendPowerSignal();
    assert.match(p.messages.at(-1),/Access denied/);
});
test('Login pages, queued commands and failed connections never claim success',async()=>{
    const p=phone();
    for(const reply of ['<html>Login</html>',{status:'scheduled'},{status:'stopped_all'}]){
        p.reply=reply;
        await p.window.sendStopSignal();
        assert.doesNotMatch(p.messages.at(-1),/success|halted|stopped\./i);
    }
    p.fetch=async()=>{throw Error('offline')};
    await p.window.sendStopSignal();
    assert.match(p.messages.at(-1),/Could not confirm/);
});
test('Duplicate taps do not dispatch concurrent service actions',async()=>{
    const p=phone();
    await Promise.all([p.window.sendStopSignal(),p.window.sendPowerSignal()]);
    assert.equal(p.calls.length,1);
});
