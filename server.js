const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const PORT = process.env.PORT || 10000;
const knowledge = JSON.parse(fs.readFileSync(path.join(__dirname, "legal-starter.json"), "utf8"));
const allowedOrigin = process.env.FRONTEND_ORIGIN || "https://nyaysaathi-ai.onrender.com";
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const buckets = new Map();
function send(res, status, body, origin) {
  res.writeHead(status, {"content-type":"application/json; charset=utf-8","access-control-allow-origin":origin || allowedOrigin,"access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"content-type","vary":"Origin"});
  res.end(JSON.stringify(body));
}
function retrieve(question) {
  const terms = [...new Set(question.toLowerCase().match(/[a-z0-9]{3,}/g) || [])];
  return knowledge.documents.map(doc => {
    const hay = (doc.title+" "+doc.topics.join(" ")+" "+doc.text).toLowerCase();
    const score = terms.reduce((n,t)=>n+(hay.includes(t)?(doc.topics.join(" ").toLowerCase().includes(t)?3:1):0),0);
    return {...doc,score};
  }).filter(d=>d.score>0).sort((a,b)=>b.score-a.score).slice(0,4);
}
async function handle(req,res) {
  const origin = req.headers.origin || allowedOrigin;
  if (req.method==="OPTIONS") return send(res,204,{},origin);
  const url = new URL(req.url,"http://localhost");
  if (req.method==="GET" && url.pathname==="/api/health") return send(res,200,{ok:true,service:"NyaySaathi legal assistant",knowledgeDocuments:knowledge.documents.length,aiConfigured:Boolean(process.env.GEMINI_API_KEY)},origin);
  if (req.method!=="POST" || url.pathname!=="/api/ask") return send(res,404,{error:"Not found"},origin);
  const ip = req.headers["x-forwarded-for"]?.split(",")[0] || "unknown";
  const now=Date.now(), bucket=buckets.get(ip);
  if (bucket && now-bucket.start<60000 && bucket.count>=12) return send(res,429,{error:"Please wait a minute before asking more questions."},origin);
  if (!bucket || now-bucket.start>=60000) buckets.set(ip,{start:now,count:1}); else bucket.count++;
  let raw="";
  for await (const chunk of req) { raw+=chunk; if(raw.length>12000) return send(res,413,{error:"Question is too long."},origin); }
  let data; try { data=JSON.parse(raw); } catch { return send(res,400,{error:"Invalid request."},origin); }
  const question=String(data.question||"").trim();
  if(question.length<4 || question.length>3000) return send(res,400,{error:"Please enter a question between 4 and 3,000 characters."},origin);
  const docs=retrieve(question);
  if(!docs.length) return send(res,200,{answer:"I don't yet have a sufficiently relevant verified document in my current legal library to answer this safely. I won't guess. Try a more specific question or check back as the library expands.",sources:[],grounded:false},origin);
  if(!process.env.GEMINI_API_KEY) return send(res,503,{error:"Free AI setup is incomplete. Add the Gemini API key securely in the backend environment.",setupRequired:true,provider:"Google Gemini"},origin);
  const context=docs.map((d,i)=>"DOCUMENT "+(i+1)+"\nTitle: "+d.title+"\nJurisdiction: "+d.jurisdiction+"\nText: "+d.text).join("\n\n");
  const instructions = `You are NyaySaathi AI, a careful Indian legal information assistant for ordinary citizens. Explain in simple, respectful language. Answer only from the supplied retrieved documents. The retrieved library is small and incomplete; never imply it covers all Indian law. Do not invent legal provisions, case names, deadlines, punishments, fees, procedures or citations. If the context does not support an answer, say clearly that the current library cannot verify it. Distinguish Central and State law, and note jurisdiction and commencement/transition issues when relevant. Give practical steps in numbered order where useful. Separate what the law says from practical suggestions. Mention urgent safety steps where relevant. Never guarantee outcomes or act as a lawyer. Do not ask for Aadhaar, OTP, passwords, PINs, bank details or unnecessary sensitive personal information. End with a brief note that this is general legal information, not personalised legal advice. Cite only the supplied document titles and URLs; include a Sources list with the exact URLs when relevant.`;
  try {
    const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(MODEL)+":generateContent?key="+encodeURIComponent(process.env.GEMINI_API_KEY),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({systemInstruction:{parts:[{text:instructions}]},contents:[{role:"user",parts:[{text:"CITIZEN QUESTION:\n"+question+"\n\nRETRIEVED LEGAL DOCUMENTS:\n"+context}]}],generationConfig:{temperature:0.2,maxOutputTokens:1400}})});
    const payload=await response.json();
    if(!response.ok) { console.error("AI provider request failed",response.status); return send(res,502,{error:"The AI service could not complete this request. Please try again later."},origin); }
    const answer=(payload.candidates?.[0]?.content?.parts||[]).map(x=>x.text||"").join("\n").trim();
    if(!answer) return send(res,502,{error:"The AI service returned no usable answer."},origin);
    const sources=docs.map(d=>({title:d.title,url:(d.text.match(/https?:\/\/[^\s;]+/)||[])[0]||"",jurisdiction:d.jurisdiction}));
    return send(res,200,{answer,sources,grounded:true,notice:"Based on the retrieved starter legal library. Verify current law and amendments before acting."},origin);
  } catch(err) { console.error("AI request error",err.message); return send(res,502,{error:"Unable to reach the AI service. Please try again."},origin); }
}
http.createServer((req,res)=>handle(req,res).catch(()=>send(res,500,{error:"Unexpected server error."}))).listen(PORT,"0.0.0.0",()=>console.log("NyaySaathi API listening on "+PORT));
