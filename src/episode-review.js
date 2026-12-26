const modal=document.querySelector('#episode-review')
const select=modal.querySelector('select'), input=modal.querySelector('input'), list=modal.querySelector('section')
const prev=modal.querySelector('#ep-prev'), next=modal.querySelector('#ep-next')
const views={storyboard:'Shot states',actions:'Action graph',timeline:'Review edit v2',assembly:'Assembly v1',gate:'Gate comparison',repairs:'Repairs',failures:'Review history',roles:'Reference settings',experiments:'Render tests',validation:'Validation',comparisons:'Strength comparison',repetition:'Repetition'}
for(const [id,title] of Object.entries(views))select.add(new Option(title,id))
let offset=0,version=0
async function render(reset=false){
  if(reset)offset=0
  const serial=++version
  const r=await window.zaudeReview.read({view:select.value,query:input.value,offset,limit:12}).catch(e=>({error:e.message}))
  if(serial!==version)return
  list.replaceChildren()
  modal.querySelector('span').textContent=r.total ? (offset+1)+'–'+(offset+r.rows.length)+' of '+r.total : ''
  prev.disabled=!offset
  next.disabled=!(offset+12<r.total)
  if(r.image){const img=new Image();img.src=r.image;img.alt=views[select.value];list.append(img)}
  else if(!r.rows?.length)list.textContent=r.error||'No matches'
  else for(const row of r.rows){
    if(typeof row==='string'){const p=document.createElement('p');p.textContent=row;list.append(p);continue}
    const item=document.createElement('details'),head=document.createElement('summary'),body=document.createElement('pre')
    head.textContent=[row.shot_key||row.id||row.name||row.shot_id||row.trial_id||select.value,row.purpose||row.action||row.decision||row.verdict||row.suite,row.observed].filter(Boolean).join('   ·   ')
    body.textContent=JSON.stringify(row,null,2);item.append(head,body);list.append(item)
  }
  list.scrollTop=0
}
document.querySelector('#episode-open').onclick=()=>{modal.showModal();if(window.zaudeReview)render(true);else list.textContent='Open the Zaude desktop editor to read local review files.'}
select.onchange=input.oninput=()=>render(true)
prev.onclick=()=>{offset=Math.max(0,offset-12);render()}
next.onclick=()=>{offset+=12;render()}
