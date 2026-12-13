// Copyright (c) 2026 Mamadou Kane Diallo <petitkanediallo@gmail.com>
// SPDX-License-Identifier: MIT
import {Outbox,httpSender} from '/src/outbox.js';
import {openOutboxStore} from '/src/indexeddb.js';
const $ = id => document.getElementById(id);
const status = text => { $('status').textContent = text; };
const states = {pending:'En attente',acknowledged:'Confirmé',blocked:'Bloqué'};
function show(target,rows) {
  const list = $(target);
  list.replaceChildren();
  for(const row of rows) {
    const item = document.createElement('li'), info = document.createElement('small');
    item.textContent = JSON.parse(row.body).text;
    info.textContent = row.state ? row.id.slice(0,8)+' · '+states[row.state]+' · Tentatives '+row.attempts : row.key.slice(0,8)+' · Reçu '+row.receipt_id.slice(0,8);
    item.append(info); list.append(item);
  }
  if(!rows.length) list.textContent='Aucun message';
}
async function main() {
  const store = await openOutboxStore('kane-demo-v1');
  const send = httpSender('/api/messages',(url,options)=>{
    if($('pause').checked) throw Error('Paused');
    if($('drop').checked) {
      options.headers['X-Demo-Drop-Ack']='1';
      $('drop').checked=false;
    }
    return fetch(url,options);
  });
  const box = new Outbox({store,getScope:()=> 'demo',send});
  let busy=false;
  async function sync() {
    if(busy) return;
    busy=true;
    try {
      if(!$('pause').checked) await box.flush();
      const rows=await box.list();
      show('client',rows.slice(-100).reverse());
      const n=rows.filter(item=>item.state==='pending').length;
      status($('pause').checked?'Envois suspendus. Les messages restent dans ce navigateur.':n?'En attente de confirmation. Nouvel essai automatique.':'File à jour. Vérifiez les identifiants ci-dessous.');
      const response=await fetch('/_demo/messages');
      if(!response.ok) throw Error('Serveur');
      show('server',await response.json());
    } catch {status('Synchronisation interrompue. Vérifiez le stockage et le serveur local.');}
    finally { busy=false; }
  }
  $('pause').checked=sessionStorage.getItem('kane-demo-pause')==='yes';
  $('pause').onchange=()=>{ sessionStorage.setItem('kane-demo-pause',$('pause').checked?'yes':'no'); sync(); };
  $('sync').onclick=sync;
  $('add').disabled=$('sync').disabled=false;
  document.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const text=$('message').value.trim();
    if(!text) return;
    $('add').disabled=true;
    try {await box.enqueue({text}); $('message').value=''; await sync();}
    catch {status('Enregistrement local impossible. Conservez votre texte.');}
    finally { $('add').disabled=false; }
  };
  await sync();
  setInterval(sync,2200);
}
main().catch(()=>status('Stockage indisponible. Aucun envoi effectué.'));
