/* Public Permutas SQL transport. Preserves the existing UI and never falls
 * back to Google while sqlEnabled is true. No passwords, OTPs or raw commands
 * are persisted. A missing receipt is NOT treated as proof of rollback. */
(function(root){
 'use strict';
 var UNIT='01gbm',KEY='bnx:permutas:sql:01gbm:pending:v1',CHALLENGES='bnx:permutas:sql:01gbm:challenges:v1';
 var ISSUES='bnx:permutas:sql:01gbm:issues:v1',ISSUE='solicitarCodigoCancelamentoPermuta',CONFIRM='confirmarCancelamentoPermuta';
 var UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/;
 var WRITE=['enviarPermuta','solicitarCodigoCancelamentoPermuta','confirmarCancelamentoPermuta'];
 var ACTIONS=['teste','carregarMilitares','getInitialData','buscarMilitarPorRG','consultarPermutasFuturas','consultarHistoricoPermutas','consultarSolicitacao'].concat(WRITE);
 var rows=new Map(),labels=new Map(),activeWrite=null;
 var UNKNOWN='Não foi possível confirmar o resultado. Esta solicitação não será reenviada. Clique novamente para consultar o resultado antes de continuar.';
 var WAIT='A solicitação anterior ainda não teve o resultado confirmado. Nenhum novo envio foi feito. Aguarde e consulte novamente.';
 var CODE_WAIT='Não foi possível confirmar a emissão. Se já recebeu o código, use Confirmar Cancelamento. Caso contrário, clique em Enviar Código para conferir e retomar o mesmo pedido.';
 var CODE_FOUND='O código já foi gerado. Confira seu e-mail. Se recebeu o código, use Confirmar Cancelamento. Nenhum novo código foi enviado.';
 function fail(message,code){var e=new Error(message);e.code=code||'PERMUTA_SQL_CLIENT_UNAVAILABLE';return e;}
 function plain(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
 function text(v){return String(v==null?'':v).trim();}
 function email(v){return text(v).toLowerCase();}
 function rg(v){return text(v).replace(/\D/g,'');}
 function cfg(){
  var c=root.BRAVONEXO_CONFIG;
  if(!c||c.sqlEnabled!==true||c.codigoUnidade!==UNIT||
   c.apiUrl!=='https://ciqctdckqmopdeoigzfz.supabase.co/functions/v1/permutas-public')
   throw fail('A conexão atualizada de Permutas ainda não está disponível.');
  return c;
 }
 function uuid(){
  var c=root.crypto;
  if(c&&typeof c.randomUUID==='function'){var v=c.randomUUID().toLowerCase();if(UUID.test(v))return v;}
  if(!c||typeof c.getRandomValues!=='function')throw fail('Não foi possível preparar uma solicitação segura neste navegador.');
  var b=new Uint8Array(16);c.getRandomValues(b);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  var h=Array.from(b,function(x){return x.toString(16).padStart(2,'0');}).join('');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
 }
 function storageRead(key){
  try{var v=root.sessionStorage.getItem(key);if(v!==null&&v.length>32768)throw Error();return v===null?null:JSON.parse(v);}
  catch(_){throw fail('Não foi possível conferir a solicitação desta janela. Reabra o aplicativo em uma janela normal do navegador.','PERMUTA_SQL_STORAGE_UNAVAILABLE');}
 }
 function storageWrite(key,value){
  try{if(value===null)root.sessionStorage.removeItem(key);else root.sessionStorage.setItem(key,JSON.stringify(value));}
  catch(_){throw fail('Não foi possível guardar a confirmação desta janela. Nenhum novo envio será feito.','PERMUTA_SQL_STORAGE_UNAVAILABLE');}
 }
 function validPending(p){
  if(!plain(p)||p.v!==1||p.unit!==UNIT||!WRITE.includes(p.action)||!UUID.test(p.operationId||'')||!UUID.test(p.requestId||'')||
   typeof p.email!=='string'||p.email!==email(p.email)||!SHA.test(p.fingerprint||'')||!['pending','uncertain'].includes(p.phase)||
   p.action!=='enviarPermuta'&&(!Number.isSafeInteger(p.expectedRevision)||p.expectedRevision<0)||
   Object.keys(p).some(function(k){return !['v','unit','action','operationId','requestId','email','fingerprint','phase','expectedRevision'].includes(k);}))
   throw fail('A solicitação desta janela precisa ser conferida antes de continuar.','PERMUTA_SQL_STORAGE_INVALID');
  return p;
 }
 // Only issuing a code gets its own scope. An admission or an actual
 // cancellation with an unknown result still gates all subsequent writes.
 function issues(){
  var list=storageRead(ISSUES);
  if(list===null)return [];
  if(!Array.isArray(list)||list.some(function(p){return validPending(p).action!==ISSUE;}))
   throw fail('Não foi possível conferir os pedidos de código desta janela.','PERMUTA_SQL_STORAGE_INVALID');
  return list;
 }
 function sameIssue(p,d,fp){
  // The v1 fingerprint does not include requestId.
  return p.requestId===d.requestId&&p.expectedRevision===d.expectedRevision&&p.email===d.email&&p.fingerprint===fp;
 }
 function track(p,keep){
  if(p.action!==ISSUE)return storageWrite(KEY,keep?p:null);
  var list=issues().filter(function(old){
   if(!sameIssue(old,p,p.fingerprint))return true;
   if(old.operationId!==p.operationId)throw fail(CODE_WAIT,'PERMUTA_SQL_STORAGE_INVALID');
   return false;
  });
  if(keep)list.push(p);
  if(JSON.stringify(list).length>32768)throw fail('Há muitos pedidos de código nesta janela. Confira os pedidos anteriores.','PERMUTA_SQL_STORAGE_UNAVAILABLE');
  storageWrite(ISSUES,list.length?list:null);
 }
 function pending(){
  var p=storageRead(KEY);
  if(p===null||validPending(p).action!==ISSUE)return p;
  // v3.68 put every operation in KEY. Copy the original identity before
  // clearing it so even an interrupted migration can safely run again.
  track(p,true);
  storageWrite(KEY,null);
  return null;
 }
 function challengeKey(requestId,address){return requestId+'|'+address;}
 function challengeMap(){
  var c=storageRead(CHALLENGES);if(c===null)return {};
  if(!plain(c)||Object.keys(c).length>100)throw fail('Atualize a consulta das permutas antes de continuar.');
  Object.keys(c).forEach(function(k){
   var v=c[k];if(!plain(v)||!UUID.test(v.requestId||'')||!UUID.test(v.challengeId||'')||!Number.isSafeInteger(v.challengeRevision)||v.challengeRevision<0||
    !Number.isSafeInteger(v.expectedRevision)||v.expectedRevision<0||typeof v.email!=='string'||v.email!==email(v.email)||
    k!==challengeKey(v.requestId,v.email)||Object.keys(v).some(function(x){return !['requestId','challengeId','challengeRevision','expectedRevision','email'].includes(x);}))
    throw fail('Atualize a consulta das permutas antes de continuar.');
  });return c;
 }
 function rememberChallenge(result,address,expected){
  var r=result&&result.resposta||result;if(!plain(r)||!UUID.test(r.requestId||'')||!UUID.test(r.challengeId||'')||
   !Number.isSafeInteger(r.challengeRevision)||r.challengeRevision<0)return;
  var all=challengeMap(),k=challengeKey(r.requestId,address),old=all[k],rev=Number.isSafeInteger(expected)?expected:old&&old.expectedRevision;
  if(!Number.isSafeInteger(rev)||rev<0)return;
  all[k]={requestId:r.requestId,challengeId:r.challengeId,challengeRevision:r.challengeRevision,expectedRevision:rev,email:address};
  if(Object.keys(all).length>100)delete all[Object.keys(all)[0]];
  storageWrite(CHALLENGES,all);
 }
 async function fingerprint(action,data){
  // Never hash or persist the six-digit code: another confirmation attempt
  // always gets a new operation, and an uncertain one is receipt-only.
  var safe={};Object.keys(data).sort().forEach(function(k){if(!['codigo','operationId','requestId'].includes(k))safe[k]=data[k];});
  var c=root.crypto;
  if(!c||!c.subtle||typeof c.subtle.digest!=='function')throw fail('Atualize o navegador para enviar esta solicitação com segurança.');
  var bytes=new TextEncoder().encode(JSON.stringify([action,safe])),h=await c.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(h),function(x){return x.toString(16).padStart(2,'0');}).join('');
 }
 function resultError(value){return fail(value&&value.mensagem||value&&value.resposta&&value.resposta.mensagem||'Não foi possível concluir esta solicitação.');}
 function checkResult(value){
  if(!plain(value)||typeof value.sucesso!=='boolean')throw fail('Não foi possível conferir a resposta do sistema.');
  if(value.sucesso===false||value.ok===false||value.resposta&&value.resposta.sucesso===false)throw resultError(value);
  return value;
 }
 async function post(action,data,write,timeoutMs=45000){
  var c=cfg(),abort=new AbortController(),timer=setTimeout(function(){abort.abort();},timeoutMs),response,value;
  try{
   response=await root.fetch(c.apiUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({acao:action,dados:data}),
    credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:abort.signal});
   if(response.redirected)throw Error('redirect');
   value=await response.json();
   if(!plain(value)||typeof value.sucesso!=='boolean')throw Error('invalid response');
   if(write&&(value.incerto===true||response.status>=500)){var unknown=fail(UNKNOWN,'PERMUTA_SQL_RESULT_UNCONFIRMED');unknown.incerto=true;throw unknown;}
   if(!response.ok&&value.sucesso!==false)throw Error('invalid status');
   return value;
  }catch(e){
   if(write&&(e.incerto||!response||!plain(value)||typeof value.sucesso!=='boolean')){
    var uncertain=fail(UNKNOWN,'PERMUTA_SQL_RESULT_UNCONFIRMED');uncertain.incerto=true;throw uncertain;
   }
   throw e&&e.message?e:fail('Falha de comunicação com o sistema.');
  }finally{clearTimeout(timer);}
 }
 function canonical(action,data){
  var d=plain(data)?data:{};
  if(['teste','carregarMilitares','getInitialData'].includes(action))return {};
  if(['buscarMilitarPorRG','consultarPermutasFuturas','consultarHistoricoPermutas'].includes(action))return {rgConsulta:rg(d.rgConsulta||d.rg)};
  if(action==='enviarPermuta')return {email:email(d.email),dataServico:text(d.dataServico),rgEntra:rg(d.rgEntra),rgSai:rg(d.rgSai),observacoes:text(d.observacoes)};
  if(action==='consultarSolicitacao')return {operationId:text(d.operationId),email:email(d.email)};
  var line=text(d.linha||d.row||d.idPermuta||d.id),m=rows.get(line);
  // A legacy line is only a UI lookup hint. SQL receives UUID+revision CAS.
  // Caller-supplied identity never overrides the most recent fetched metadata.
  if(!m||!UUID.test(m.requestId)||!Number.isSafeInteger(m.expectedRevision))
   throw fail('Atualize a consulta das permutas antes de solicitar o cancelamento.','PERMUTA_SQL_REFRESH_REQUIRED');
  var value={requestId:m.requestId,expectedRevision:m.expectedRevision,rgConsulta:rg(d.rgConsulta||d.rg),email:email(d.email||d.emailConfirmacao)};
  return value;
 }
 function withChallenge(value,input){
  var ch=challengeMap()[challengeKey(value.requestId,value.email)];
  if(!ch||ch.expectedRevision!==value.expectedRevision)throw fail('Solicite um código para esta permuta antes de confirmar.');
  return {...value,challengeId:ch.challengeId,challengeRevision:ch.challengeRevision,codigo:text(input.codigo).replace(/\D/g,'')};
 }
 function sanitizeAdmission(value){
  var r=value.resposta||value,out={};Object.keys(r).forEach(function(k){if(k!=='linhaProcessamento')out[k]=r[k];});
  return value.resposta?Object.assign({},value,{resposta:out}):out;
 }
 async function receiptFor(p){
  // Do not add a second full write timeout to a dropped code request.
  var response;
  try{
   response=await post('consultarSolicitacao',{operationId:p.operationId,email:p.email},false,p.action===ISSUE?6000:45000);
  }catch(e){
   if(p.action!==ISSUE)throw e;
   throw fail('Não foi possível conferir o código agora. Aguarde a conexão voltar e tente novamente. Nenhum novo pedido foi enviado.','PERMUTA_SQL_RESULT_UNCONFIRMED');
  }
  checkResult(response);var r=response.resposta;
  var bad=fail(p.action===ISSUE?CODE_WAIT:WAIT,'PERMUTA_SQL_RESULT_UNCONFIRMED');
  if(!plain(r)||r.operationId!==p.operationId||typeof r.found!=='boolean')throw bad;
  if(!r.found){
   if(Object.keys(r).some(function(k){return k!=='found'&&k!=='operationId';}))throw bad;
   return null;
  }
  if(r.requestId!==p.requestId)throw bad;
  if(p.action===ISSUE){
   if(r.ok!==true||r.outcome!=='issued'||!UUID.test(r.challengeId||'')||
    (r.challengeRevision!==undefined&&r.challengeRevision!==0))throw bad;
   // The receipt describes the original issuance, not email delivery.
   r.challengeRevision=0;
  }else if(p.action===CONFIRM){
   var ch=challengeMap()[challengeKey(p.requestId,p.email)],cancelled=r.outcome==='cancel';
   if(!ch||ch.expectedRevision!==p.expectedRevision||ch.challengeId!==r.challengeId||
    !['cancel','invalid-code','expired','blocked'].includes(r.outcome)||r.ok!==cancelled||
    r.requestRevision!==p.expectedRevision+(cancelled?1:0)||
    !Number.isSafeInteger(r.challengeRevision)||r.challengeRevision<1||
    (r.challengeRevision!==ch.challengeRevision+1&&r.challengeRevision!==ch.challengeRevision))throw bad;
  }else if(r.ok!==true||r.outcome!==undefined||r.challengeId!==undefined){
   throw bad;
  }
  rememberChallenge(response,p.email,p.expectedRevision);
  track(p,false);
  return response;
 }
 async function resolve(p,currentAction,currentData,currentFingerprint){
  var response=await receiptFor(p);
  if(!response)throw fail(p.action===ISSUE?CODE_WAIT:WAIT,'PERMUTA_SQL_RESULT_UNCONFIRMED');
  var r=response.resposta;
  if(currentAction==='consultarSolicitacao')return response;
  if(p.action!==currentAction||p.fingerprint!==currentFingerprint||
     (currentAction!=='enviarPermuta'&&p.requestId!==currentData.requestId))
   throw fail('O resultado da solicitação anterior foi conferido. Revise os dados e clique novamente. Nenhuma nova solicitação foi enviada.','PERMUTA_SQL_PREVIOUS_RESOLVED');
  if(p.action==='enviarPermuta')return {sucesso:true,resposta:{sucesso:true,requestId:p.requestId,operationId:p.operationId,
   mensagem:'Solicitação de permuta registrada com sucesso. Os e-mails de confirmação serão enviados automaticamente em instantes.',
   militarEntra:labels.get(currentData.rgEntra)||'RG '+currentData.rgEntra,militarSai:labels.get(currentData.rgSai)||'RG '+currentData.rgSai,processamentoImediato:false}};
  return checkResult({sucesso:r.outcome==='cancel',resposta:{sucesso:r.outcome==='cancel',...r},mensagem:r.mensagem});
 }
 async function write(action,input){
  var old=pending(),data=canonical(action,input),retry=null,fp;
  if(!old&&(action===ISSUE||action===CONFIRM)){
   // Both buttons use the same non-secret identity. Resolve a lost issue
   // response before requiring local challenge metadata to confirm a code.
   var issueFp=await fingerprint(ISSUE,data);
   retry=issues().find(function(p){return sameIssue(p,data,issueFp);});
   if(retry){
    var issued=await receiptFor(retry);
    if(issued&&action===ISSUE)throw fail(CODE_FOUND,'PERMUTA_SQL_CODE_DELIVERY_UNCONFIRMED');
    if(!issued&&action===CONFIRM)throw fail(CODE_WAIT,'PERMUTA_SQL_RESULT_UNCONFIRMED');
    if(issued)retry=null;
   }
   if(action===ISSUE)fp=issueFp;
  }
  if(action===CONFIRM)data=withChallenge(data,input);
  if(!fp)fp=await fingerprint(action,data);
  if(old)return resolve(old,action,data,fp);
  // Only a fresh, explicit click on Enviar Código can resume an unreceipted
  // issue. The original operation ID is the SQL lock and one-time send key.
  var op=retry?retry.operationId:uuid(),requestId=action==='enviarPermuta'?uuid():data.requestId;
  data={...data,operationId:op,requestId:requestId};
  var p={v:1,unit:UNIT,action:action,operationId:op,requestId:requestId,email:data.email,fingerprint:fp,phase:'pending'};
  if(action!=='enviarPermuta')p.expectedRevision=data.expectedRevision;
  track(p,true);
  try{
   var response=await post(action,data,true);
   var receipt=response.resposta||response;
   if(receipt.requestId!==undefined&&receipt.requestId!==requestId||receipt.operationId!==undefined&&receipt.operationId!==op||
    response.sucesso===true&&receipt.requestId!==requestId||
    action===ISSUE&&(response.sucesso===true||receipt.challengeId!==undefined)&&
     (receipt.requestId!==requestId||!UUID.test(receipt.challengeId||'')||receipt.challengeRevision!==0)){
    var mismatch=fail(UNKNOWN,'PERMUTA_SQL_RESULT_UNCONFIRMED');mismatch.incerto=true;throw mismatch;
   }
   // A denial during a retry cannot rule out a delayed first write. Never
   // release its identity until a valid response or receipt is available.
   if(retry&&!receipt.challengeId)throw resultError(response);
   rememberChallenge(response,data.email,data.expectedRevision);
   track(p,false);
  }catch(e){
   if(e.incerto||retry){
    p.phase='uncertain';track(p,true);
    if(action===ISSUE){
     // One read only. Never retry a mutation from a timeout or a page load.
     var found;
     try{found=await receiptFor(p);}catch(_){/* keep scoped identity */}
     var denied=retry&&!e.incerto&&response&&response.sucesso===false;
     var warning=fail(found?CODE_FOUND:denied?e.message:CODE_WAIT,found?'PERMUTA_SQL_CODE_DELIVERY_UNCONFIRMED':'PERMUTA_SQL_RESULT_UNCONFIRMED');
     warning.incerto=!found;throw warning;
    }
   }
   throw e;
  }
  checkResult(response);return action==='enviarPermuta'?sanitizeAdmission(response):response;
 }
 async function read(action,input){
  if(action==='consultarSolicitacao'){
   var p=pending(),explicit=plain(input)&&('operationId' in input||'email' in input);
   if(explicit){
    var id=text(input.operationId),address=email(input.email);
    if(!UUID.test(id)||!address)throw fail('Confira a identificação da solicitação.');
    if(!p||p.operationId!==id||p.email!==address)
     p=issues().find(function(v){return v.operationId===id&&v.email===address;});
   }else if(!p){
    var list=issues();
    if(list.length!==1)throw fail('Selecione a permuta para conferir o pedido de código.');
    p=list[0];
   }
   if(p)return resolve(p,action,{},'');
  }
  var data=canonical(action,input),value=checkResult(await post(action,data,false));
  if(action==='consultarPermutasFuturas'){
   var entries=value.resposta;if(!Array.isArray(entries))throw fail('Atualize a consulta das permutas antes de continuar.');
   rows.clear();entries.forEach(function(v){if(plain(v)&&UUID.test(v.requestId||'')&&Number.isSafeInteger(v.expectedRevision)&&v.expectedRevision>=0)
    rows.set(String(v.linha),{requestId:v.requestId,expectedRevision:v.expectedRevision});});
  }
  if(action==='carregarMilitares'||action==='getInitialData'){
   var all=value.militares||value.resposta;
   if(Array.isArray(all)){labels.clear();all.forEach(function(v){var id=rg(v.rg);if(id&&!labels.has(id))labels.set(id,text(v.identificacao));});}
  }
  return value;
 }
 function invoke(action,data){
  try{cfg();if(!ACTIONS.includes(action))throw fail('Esta operação não está disponível no sistema atualizado.');}
  catch(e){return Promise.reject(e);}
  if(!WRITE.includes(action)&&action!=='consultarSolicitacao')return read(action,data);
  if(activeWrite)return Promise.reject(fail('Aguarde a conclusão da solicitação em andamento. Nenhum novo envio foi feito.','PERMUTA_SQL_IN_FLIGHT'));
  var task=action==='consultarSolicitacao'?read(action,data):write(action,data);activeWrite=task;
  return task.finally(function(){if(activeWrite===task)activeWrite=null;});
 }
 root.BNXPermutasSql=Object.freeze({invoke:invoke});
})(window);
