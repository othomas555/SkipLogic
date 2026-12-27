// pages/login.js
import Head from "next/head";
import Image from "next/image";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/router";
import { supabase } from "../lib/supabaseClient";
import styles from "../styles/auth.module.css";

function Toast({ open, kind, title, message, onClose }) {
  if (!open) return null;
  const klass = kind === "error" ? styles.toastErr : styles.toastOk;

  return (
    <div className={`${styles.toast} ${klass}`} role="status" aria-live="polite">
      <div className={styles.toastHead}>
        <div className={styles.toastTitle}>{title}</div>
        <button className={styles.toastClose} onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className={styles.toastMsg}>{message}</div>
    </div>
  );
}

export default function Login() {
  const router = useRouter();

  const [loginCode, setLoginCode] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState({ open: false, kind: "ok", title: "", message: "" });

  const loginType = useMemo(() => {
    const raw = router.query?.type;
    return raw === "driver" ? "driver" : "office";
  }, [router.query]);

  const isDriver = loginType === "driver";

  async function onSubmit(e) {
    e.preventDefault();
    if (loading) return;

    setLoading(true);

    try {
      if (isDriver) {
        const res = await fetch("/api/driver/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          credentials: "include",
          body: JSON.stringify({
            login_code: loginCode,
            password,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data.ok) {
          throw new Error(data?.error || "Login failed");
        }

        router.push("/driver/menu");
        return;
      }

      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) throw error;

      // First login after email verification: create this company's workspace.
      const token = data?.session?.access_token;
      if (!token) throw new Error("No login session returned");
      const { data: profile, error: profileError } = await supabase
        .from("profiles").select("subscriber_id,is_active,role").eq("id", data.user.id).maybeSingle();
      if (profileError) throw profileError;
      if (profile && (profile.is_active !== true || profile.role === "driver")) {
        await supabase.auth.signOut();
        throw new Error("This account cannot access the office workspace.");
      }
      if (!profile?.subscriber_id) {
        const metadata = data.user.user_metadata || {};
        if (!metadata.company_name || !metadata.full_name) {
          throw new Error("Your company setup is incomplete. Please contact SkipLogic support.");
        }
        const response = await fetch("/api/auth/bootstrap", {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ company_name: metadata.company_name, full_name: metadata.full_name }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) throw new Error(result.error || "Company setup failed");
        router.push("/subscribe");
        return;
      }

      router.push("/app");
    } catch (err) {
      setToast({
        open: true,
        kind: "error",
        title: "Login failed",
        message: err?.message || "Please check your details and try again.",
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Head>
        <title>{isDriver ? "Driver sign in • SkipLogic" : "Office sign in • SkipLogic"}</title>
      </Head>

      <div className={styles.page}>
        <div className={styles.bg} aria-hidden="true" />
        <div className={styles.grid} aria-hidden="true" />

        <div className={styles.shell}>
          <header className={styles.header}>
            <Link href="/" className={styles.brand} aria-label="SkipLogic home">
              <Image src="/brand/icon.svg" alt="SkipLogic" width={34} height={34} />
              <span className={styles.brandText}>
                <span className={styles.brandName}>SkipLogic</span>
                <span className={styles.brandTag}>Operations platform for skip hire</span>
              </span>
            </Link>

            <div className={styles.headerRight}>
              {isDriver ? (
                <>
                  <span className={styles.headerHint}>Office user?</span>
                  <Link className={styles.headerPill} href="/login?type=office">
                    Office login
                  </Link>
                </>
              ) : (
                <>
                  <span className={styles.headerHint}>New here?</span>
                  <Link className={styles.headerPill} href="/signup">
                    Create account
                  </Link>
                </>
              )}
            </div>
          </header>

          <main className={styles.main}>
            <section className={styles.left}>
              <span className="sl-chip">
                <span className="sl-chipDot" />
                {isDriver ? "Driver access" : "Secure sign-in"}
              </span>

              <h1 className={styles.h1}>{isDriver ? "Driver sign in." : "Welcome back."}</h1>

              <p className={styles.p}>
                {isDriver
                  ? "Sign in to view your runs, update job status and keep the office informed."
                  : "Sign in to manage jobs, scheduling, drivers, billing and compliance."}
              </p>

              <div className={styles.featurePanel}>
                <div className={styles.featureTop}>
                  <div className={styles.featureTitle}>{isDriver ? "For drivers" : "Quick tips"}</div>
                  <span className="sl-chip">
                    <span className="sl-chipDot" />
                    Ops-first
                  </span>
                </div>

                <div className={styles.featureBody}>
                  <div className={styles.row}>
                    <div className={styles.iconBox}>{isDriver ? "🚚" : "⚡"}</div>
                    <div>
                      <div className={styles.rowTitle}>{isDriver ? "Daily runs" : "Fast navigation"}</div>
                      <div className={styles.rowSub}>
                        {isDriver
                          ? "Check your assigned jobs and work through the day clearly."
                          : "Use the left sidebar inside the app."}
                      </div>
                    </div>
                  </div>

                  <div className={styles.row}>
                    <div className={styles.iconBox}>{isDriver ? "📍" : "🔔"}</div>
                    <div>
                      <div className={styles.rowTitle}>{isDriver ? "Status updates" : "Notifications"}</div>
                      <div className={styles.rowSub}>
                        {isDriver
                          ? "Keep collections, deliveries and timing updates moving."
                          : "Timing messages and alerts keep you ahead."}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className={styles.smallPrint}>
                <span className={styles.dot} />
                {isDriver
                  ? "Your office must set your account up before you can sign in."
                  : "If you’ve just signed up, check your email to confirm first."}
              </div>
            </section>

            <section className={styles.right}>
              <div className={styles.card}>
                <div className={styles.cardHeader}>
                  <div className={styles.eyebrow}>{isDriver ? "Driver sign in" : "Office sign in"}</div>
                  <h2 className={styles.h2}>{isDriver ? "Access your driver account" : "Access your workspace"}</h2>
                  <p className={styles.sub}>
                    {isDriver
                      ? "Use the driver login code and password given to you by the office."
                      : "Use the email and password you registered with."}
                  </p>
                </div>

                <form className={styles.form} onSubmit={onSubmit}>
                  {isDriver ? (
                    <label className={styles.label}>
                      Driver login code
                      <input
                        className="sl-input"
                        value={loginCode}
                        onChange={(e) => setLoginCode(e.target.value)}
                        placeholder="e.g. aburnell"
                        autoComplete="username"
                      />
                    </label>
                  ) : (
                    <label className={styles.label}>
                      Email
                      <input
                        className="sl-input"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@company.co.uk"
                        autoComplete="email"
                      />
                    </label>
                  )}

                  <label className={styles.label}>
                    Password
                    <input
                      className="sl-input"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Your password"
                      autoComplete="current-password"
                      type="password"
                    />
                  </label>

                  <button className="sl-btn sl-btnPrimary" type="submit" disabled={loading}>
                    {loading ? "Signing in…" : isDriver ? "Sign in as driver" : "Sign in"}
                  </button>

                  <div className={styles.helpRow}>
                    {isDriver ? (
                      <Link href="/login?type=office" className="sl-link">
                        Office login
                      </Link>
                    ) : (
                      <>
                        <Link href="/signup" className="sl-link">
                          Create an account
                        </Link>
                        <span>•</span>
                        <Link href="/forgot-password" className="sl-link">
                          Forgot password
                        </Link>
                      </>
                    )}
                  </div>
                </form>
              </div>
            </section>
          </main>
        </div>

        <Toast
          open={toast.open}
          kind={toast.kind}
          title={toast.title}
          message={toast.message}
          onClose={() => setToast((t) => ({ ...t, open: false }))}
        />
      </div>
    </>
  );
}
