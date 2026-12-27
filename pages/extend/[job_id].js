import { useRouter } from "next/router";
import { useState } from "react";

function asText(v) {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

export default function ExtendJobPage() {
  const router = useRouter();

  const rawJobId = router.query?.job_id;
  const jobId = Array.isArray(rawJobId) ? rawJobId[0] : rawJobId;

  const rawToken = router.query?.token;
  const token = Array.isArray(rawToken) ? rawToken[0] : rawToken;

  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

  async function run() {
    if (working || !jobId || !token) return;
    setWorking(true);
    setError("");
    try {
      const res = await fetch("/api/term-hire/create-checkout", {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({job_id:jobId,token,weeks:1}),
      });
      const json=await res.json().catch(()=>({}));
      if(!res.ok||!json.ok||!json.url)throw Error(json.error||"Could not start extension checkout");
      window.location.assign(json.url);
    } catch(err) {setError(err?.message||"Could not start checkout");setWorking(false);}
  }

  return (
    <main style={pageStyle}>
      <div style={cardStyle}>
        <h1 style={titleStyle}>Extend skip hire</h1>

        {!router.isReady ? <p>Loading…</p> : !jobId || !token ? (
          <p style={errorStyle}>This extension link is incomplete. Please contact the office.</p>
        ) : (
          <>
            <p style={textStyle}>Extend your skip hire by one week. Your operator's price will be shown on the secure payment page before you pay.</p>
            {error && <div role="alert" style={errorStyle}>{error}</div>}
            <button type="button" style={primaryBtn} disabled={working} onClick={run}>{working?"Preparing secure payment…":"Continue to secure payment"}</button>
            <p style={textStyle}>If you have already paid, do not pay again. Contact the office if you need help.</p>
          </>
        )}
      </div>
    </main>
  );
}

/* styles */
const pageStyle = {
  minHeight: "100vh",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 24,
  background: "#f8fafc",
  fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
};

const cardStyle = {
  width: "100%",
  maxWidth: 560,
  background: "#fff",
  border: "1px solid #e5e7eb",
  borderRadius: 16,
  padding: 24,
  boxShadow: "0 8px 30px rgba(0,0,0,0.06)",
};

const titleStyle = {
  margin: "0 0 12px",
  fontSize: 28,
  color: "#111827",
};

const textStyle = {
  margin: "0 0 10px",
  color: "#374151",
  lineHeight: 1.6,
};

const errorStyle = {
  marginBottom: 14,
  padding: 12,
  borderRadius: 10,
  border: "1px solid #fecaca",
  background: "#fff1f2",
  color: "#991b1b",
};

const primaryBtn = {
  padding: "10px 14px",
  borderRadius: 10,
  border: "1px solid #111827",
  background: "#111827",
  color: "#fff",
  fontWeight: 700,
  cursor: "pointer",
};

const secondaryBtn = {
  padding: "10px 14px",
  borderRadius: 10,
  border: "1px solid #d1d5db",
  background: "#fff",
  color: "#111827",
  fontWeight: 600,
  textDecoration: "none",
};
