(() => {
  const root = document.getElementById('trackingResult');
  const form = document.querySelector('.tracking-search');
  const input = document.getElementById('sn');
  let countdownTimer = null;
  const stageDefs = [
    {types:['SUBMITTED'],label:'Order / letter submitted',detail:'Your correspondence was registered by the receiving office.'},
    {types:['FORWARDED_TO_PA'],label:'Forwarded to Personal Assistant',detail:'The letter was routed to the Personal Assistant.'},
    {types:['RECEIVED_BY_PA'],label:'Received and acknowledged',detail:'The Personal Assistant confirmed receipt.'},
    {types:['FORWARDED_TO_CEO'],label:'Forwarded to CEO',detail:'The letter was sent for executive review.'},
    {types:['REPLIED','APPOINTMENT_SET','NO_ACTION_FILED'],label:'Final action recorded',detail:'The office has recorded an action on this correspondence.'}
  ];
  const labels = {SUBMITTED:'Letter submitted',FORWARDED_TO_PA:'Forwarded to Personal Assistant',RECEIVED_BY_PA:'Acknowledged by Personal Assistant',FORWARDED_TO_CEO:'Forwarded to CEO',REPLIED:'Response issued',APPOINTMENT_SET:'Appointment scheduled',NO_ACTION_FILED:'No further action required',RETURNED_TO_CLERK:'Returned to Clerk',OWNER_NOTIFIED_PICKUP:'Sender notified for pickup',COLLECTED:'Letter collected'};
  const esc = v => String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date = v => { if(!v)return 'Awaiting update'; const d=new Date(String(v).includes('T')?v:String(v).replace(' ','T')+'Z'); return Number.isNaN(d.getTime())?'Date unavailable':d.toLocaleString([], {dateStyle:'medium',timeStyle:'short'}); };
  const duration = ms => { let s=Math.max(0,Math.floor(ms/1000)); const d=Math.floor(s/86400);s%=86400;const h=Math.floor(s/3600);s%=3600;const m=Math.floor(s/60);return `${d}d ${h}h ${m}m`; };
  function tick(){document.querySelectorAll('[data-countdown]').forEach(el=>{const target=new Date(el.dataset.countdown).getTime();if(!Number.isFinite(target)){el.textContent='Not available';return;}const delta=target-Date.now();const text=duration(Math.abs(delta));el.textContent=el.dataset.kind==='deadline'?(delta<0?`${text} overdue`:`${text} remaining`):(delta<=0?'Target time reached':`${text} remaining`);el.classList.toggle('is-overdue',el.dataset.kind==='deadline'&&delta<0);});}
  function render(data){
    const {letter,events=[],deadline,estimatedNextAt}=data;
    const eventByType=new Map(events.map(ev=>[ev.type,ev]));
    const currentStatus=letter.current_status;
    let currentIndex=stageDefs.findIndex(s=>s.types.includes(currentStatus));
    if(currentIndex<0) currentIndex=Math.max(0,stageDefs.findIndex(s=>s.types.some(t=>eventByType.has(t))));
    const terminal=['REPLIED','APPOINTMENT_SET','NO_ACTION_FILED','COLLECTED'].includes(currentStatus);
    const timeline=stageDefs.map((stage,i)=>{
      const ev=stage.types.map(t=>eventByType.get(t)).find(Boolean);
      const done=!!ev; const current=!terminal&&i===currentIndex;
      let label=ev?(labels[ev.type]||stage.label):stage.label;
      if(i===4 && !ev) label='Response / final action';
      const status=current?'current':done?'done':'pending';
      return `<li class="delivery-step ${status}"><span class="delivery-marker">${done?'✓':current?'●':String(i+1).padStart(2,'0')}</span><div class="delivery-content"><div class="delivery-heading"><strong>${esc(label)}</strong>${current?'<span class="step-tag">CURRENT STAGE</span>':done?'<span class="step-complete">COMPLETED</span>':''}</div><p>${esc(ev?.note||stage.detail)}</p><time>${ev?date(ev.occurred_at):current?'In progress':'Awaiting this stage'}</time></div></li>`;
    }).join('');
    const statusLabel=({REPLIED:'Response issued',APPOINTMENT_SET:'Appointment scheduled',NO_ACTION_FILED:'No further action required',COLLECTED:'Letter collected'}[currentStatus]||(currentStatus||'IN PROGRESS').replaceAll('_',' '));
    root.innerHTML=`<div class="tracking-heading"><div><span class="eyebrow">PACKAGE HISTORY</span><h1>Letter tracking history</h1><p>Reference <strong>${esc(letter.sn)}</strong></p></div><span class="status-chip ${terminal?'status-done':'status-live'}">${terminal?'● Completed':'● In progress'}</span></div>
      <section class="tracking-overview"><div class="overview-icon">${terminal?'✓':'↗'}</div><div><span class="eyebrow">LATEST RECORDED STATUS</span><h2>${esc(statusLabel)}</h2><p>${terminal?'A final action has been recorded for this letter.':'Your letter is moving through the organization. Follow the timeline below for its latest recorded position.'}</p></div></section>
      <section class="history-card"><div class="section-title"><div><h2>Delivery progress</h2><p>Each completed milestone includes its recorded date and time.</p></div><span class="history-count">${events.length} updates</span></div><ol class="delivery-timeline">${timeline}</ol></section>
      <section class="time-cards"><article class="time-card"><span class="eyebrow">ESTIMATED NEXT UPDATE</span><strong data-countdown="${estimatedNextAt?esc(estimatedNextAt):''}" data-kind="estimate">${estimatedNextAt?'Calculating…':'Not available'}</strong><p>Based on the configured processing target for the current stage. This is an estimate, not a guarantee.</p></article><article class="time-card deadline-card"><span class="eyebrow">OFFICIAL ACTION DEADLINE</span><strong data-countdown="${deadline?.due_at?esc(deadline.due_at):''}" data-kind="deadline">${deadline?.due_at?'Calculating…':'No official deadline recorded'}</strong><p>${deadline?.due_at?`Due ${date(deadline.due_at)} · ${esc(deadline.status||'ACTIVE').replaceAll('_',' ')}`:'No deadline has been published for this letter.'}</p></article></section>
      <p class="tracking-disclaimer">Tracking information reflects events recorded by the office. Estimated processing times may change if additional review is required.</p>`;
    if(countdownTimer)clearInterval(countdownTimer);tick();countdownTimer=setInterval(tick,1000);
  }
  async function load(sn){if(!sn){root.innerHTML='<div class="empty-tracking"><h2>Enter your reference number</h2><p>Use the letter serial number provided by the office.</p></div>';return;}root.innerHTML='<div class="loading-state">Retrieving your letter history…</div>';try{const r=await fetch('/api/track_letter',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sn})});const d=await r.json();if(!r.ok)throw new Error(d.error||'We could not find this letter.');render(d);}catch(e){root.innerHTML=`<div class="empty-tracking"><div class="empty-symbol">!</div><h2>We couldn't find that letter</h2><p>${esc(e.message)}</p><p>Check the reference number and try again.</p></div>`;}}
  form?.addEventListener('submit',e=>{e.preventDefault();const sn=input.value.trim();if(sn)location.href='/track?sn='+encodeURIComponent(sn);});
  load(document.body.dataset.trackingSn||'');
})();
