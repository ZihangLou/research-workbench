
'use strict'
const {randomBytes}=require('node:crypto')
function connect(start,project,notify){
 const channel=randomBytes(16).toString('hex')
 const engine=start({...project,channel},notify)
 return {channel,refresh:engine.refresh,close:engine.close}
}
module.exports={connect}

