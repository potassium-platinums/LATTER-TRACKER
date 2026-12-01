const msg=document.getElementById('authMessage');
const say=t=>msg.textContent=t;
const redirect=role=>location.href=`/${role.toLowerCase()}`;
fetch('/auth/status').then(r=>r.json()).then(s=>{if(!s.adminExists)document.getElementById('setupPanel').hidden=false;}).catch(()=>{});
document.getElementById('loginForm').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{const r=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(f))});const d=await r.json();if(!r.ok)throw Error(d.error);redirect(d.role);}catch(err){say(err.message);}});
document.getElementById('setupForm').addEventListener('submit',async e=>{e.preventDefault();const r=await fetch('/auth/setup-admin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});const d=await r.json();if(!r.ok)return say(d.error);redirect('ADMIN');});
document.getElementById('passkeyLogin').addEventListener('click',async()=>{
  if(!window.SimpleWebAuthnBrowser)return say('Passkey support could not load. Use password login.');
  const identifier=document.querySelector('[name=identifier]').value;if(!identifier)return say('Enter your username or email first.');
  try{let r=await fetch('/auth/passkeys/login/options',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier})});let opts=await r.json();if(!r.ok)throw Error(opts.error);const assertion=await SimpleWebAuthnBrowser.startAuthentication({optionsJSON:opts});r=await fetch('/auth/passkeys/login/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(assertion)});const result=await r.json();if(!r.ok)throw Error(result.error);location.href=result.redirect;}catch(e){say(e.message);}
});
