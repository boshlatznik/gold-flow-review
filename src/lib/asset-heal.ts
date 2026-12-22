/**
 * מסך שנתקע על "טוען את הרצפה…" כי קובץ קוד נשמר בדפדפן כ"לא נמצא" (בעלים 9.11): הקוד של האתר לא נטען בכלל, ולכן זה סקריפט בתוך הדף.
 * קובץ מ־/assets שנכשל: מבקשים מהשרת מחדש את קבצי הדף (cache: "reload" מחליף את מה שנשמר), וטוענים את הדף פעם אחת בדקה.
 */
export const ASSET_HEAL_SCRIPT = `(function(){
var KEY="gf-asset-heal",busy=false;
function list(extra){
  var out={};
  document.querySelectorAll('script[src*="/assets/"],link[rel="modulepreload"][href*="/assets/"],link[rel="stylesheet"][href*="/assets/"]').forEach(function(e){out[e.src||e.href]=1});
  try{performance.getEntriesByType("resource").forEach(function(e){if(e.responseStatus>=400&&e.name.indexOf("/assets/")>=0)out[e.name]=1})}catch(_){}
  if(extra)out[extra]=1;
  return Object.keys(out);
}
function heal(extra){
  if(busy)return true;
  try{
    if(Date.now()-(Number(sessionStorage.getItem(KEY))||0)<60000)return false;
    sessionStorage.setItem(KEY,String(Date.now()));
  }catch(_){}
  busy=true;
  window.__gfReloading=Date.now();
  Promise.all(list(extra).map(function(u){return fetch(u,{cache:"reload"}).catch(function(){})})).then(function(){location.reload()});
  return true;
}
window.__gfHealAssets=heal;
addEventListener("error",function(e){
  var t=e.target;
  if(t&&(t.tagName==="SCRIPT"||t.tagName==="LINK")&&String(t.src||t.href||"").indexOf("/assets/")>=0)heal();
},true);
})();`;
