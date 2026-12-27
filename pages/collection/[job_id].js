import { useRouter } from "next/router";
import { useState } from "react";

function asText(v) {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

export default function CollectionJobPage() {
  const router = useRouter();
  const rawJobId = router.query?.job_id;
  const rawToken = router.query?.token;

  const jobId = Array.isArray(rawJobId) ? rawJobId[0] : rawJobId;
  const token = Array.isArray(rawToken) ? rawToken[0] : rawToken;

  const [working, setWorking] = useState(false);
  const [done,setDone]=useState(false);
  const [jobNumber,setJobNumber]=useState("");
  const [error,setError]=useState("");
  async function run() {
    if(working||done||!jobId||!token)return;
    setWorking(true);setError("");
    try{
      const res=await fetch("/api/term-hire/book-collection",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({job_id:jobId,token})});
      const json=await res.json().catch(()=>({}));
      if(!res.ok||!json.ok)throw Error(json.error||"Could not request collection");
      setJobNumber(asText(json.job_number));setDone(true);
    }catch(err){setError(err?.message||"Could not request collection")}finally{setWorking(false)}
  }
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "#f8fafc",
        fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 640,
          background: "#fff",
          border: "1px solid #e5e7eb",
          borderRadius: 16,
          padding: 24,
          boxShadow: "0 8px 30px rgba(0,0,0,0.06)",
        }}
      >
        <div
          style={{
            fontSize: 12,
            fontWeight: 800,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "#6b7280",
            marginBottom: 8,
          }}
        >
          SkipLogic
        </div>

        <h1 style={{ margin: "0 0 12px", fontSize: 30, color: "#111827" }}>
          Request collection
        </h1>

        {working ? (
          <div
            style={{
              marginBottom: 14,
              padding: 12,
              borderRadius: 10,
              border: "1px solid #cfe0fb",
              background: "#edf5ff",
              color: "#1d4ed8",
              lineHeight: 1.5,
            }}
          >
            Sending your collection request…
          </div>
        ) : done ? (
          <>
            <div
              style={{
                marginBottom: 14,
                padding: 12,
                borderRadius: 10,
                border: "1px solid #bbf7d0",
                background: "#f0fdf4",
                color: "#166534",
                lineHeight: 1.5,
              }}
            >
              Your collection request has been received. The office will confirm the collection date.
            </div>

            <div
              style={{
                marginBottom: 16,
                padding: 14,
                borderRadius: 12,
                background: "#f9fafb",
                border: "1px solid #e5e7eb",
                color: "#374151",
                lineHeight: 1.7,
              }}
            >
              {jobNumber&&<div><strong>Job:</strong> {jobNumber}</div>}
              <div>
                <strong>Collection date:</strong> To be confirmed
              </div>
            </div>

            <a
              href="/"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "10px 14px",
                borderRadius: 10,
                border: "1px solid #d1d5db",
                background: "#fff",
                color: "#111827",
                fontWeight: 600,
                textDecoration: "none",
              }}
            >
              Back to site
            </a>
          </>
        ) : (
          <>
            <p>Request collection of your skip. The office will confirm the date.</p>
            {error&&<div role="alert" style={{color:"#991b1b",marginBottom:12}}>{error}</div>}
            <button type="button" disabled={!router.isReady||!jobId||!token} onClick={run} style={{padding:"10px 14px",fontWeight:700}}>Confirm collection request</button>
            {router.isReady&&(!jobId||!token)&&<p>This link is incomplete. Contact the office.</p>}
          </>
        )}
      </div>
    </main>
  );
}
