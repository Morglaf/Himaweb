use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;
use thiserror::Error;
use tokio::process::Command;
use tokio::time::timeout;

#[derive(Debug, Error)]
pub enum CliError {
    #[error("timeout après {0:?}")]
    Timeout(Duration),
    #[error("échec lancement: {0}")]
    Spawn(String),
    #[error("code de sortie {code}: {stderr}")]
    Exit { code: i32, stderr: String },
    #[error("JSON invalide: {0}")]
    Json(String),
    #[error("{0}")]
    Message(String),
}

pub type CliResult<T> = Result<T, CliError>;

/// Timeout / serveur IMAP qui ne répond plus — candidat à l’auto-déconnexion.
pub fn is_connectivity_error(err: &CliError) -> bool {
    match err {
        CliError::Timeout(_) => true,
        CliError::Spawn(m) | CliError::Message(m) | CliError::Json(m) => {
            connectivity_message(m)
        }
        CliError::Exit { stderr, .. } => connectivity_message(stderr),
    }
}

fn connectivity_message(m: &str) -> bool {
    let l = m.to_ascii_lowercase();
    l.contains("timeout")
        || l.contains("timed out")
        || l.contains("stopped responding")
        || l.contains("connection reset")
        || l.contains("connection refused")
        || l.contains("broken pipe")
        || l.contains("network is unreachable")
        || l.contains("temporarily unavailable")
}

#[derive(Clone)]
pub struct CliRunner {
    timeout: Duration,
}

/// Évite le flash de console Windows quand le parent est `windows_subsystem`.
#[cfg(windows)]
pub(crate) fn hide_console_for(cmd: &mut Command) {
    #[allow(unused_imports)]
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
pub(crate) fn hide_console_for(_cmd: &mut Command) {}

fn hide_console(cmd: &mut Command) {
    hide_console_for(cmd);
}

impl CliRunner {
    pub fn new(timeout: Duration) -> Self {
        Self { timeout }
    }

    fn command(bin: &str) -> Command {
        let mut cmd = Command::new(bin);
        hide_console(&mut cmd);
        // Évite le wizard interactif qui bloque indéfiniment si la config manque.
        cmd.stdin(Stdio::null());
        // Neverest découpe NEVEREST_CONFIG sur `:` → casse les chemins Windows `C:\…`.
        cmd.env_remove("NEVEREST_CONFIG");
        cmd
    }

    fn apply_cwd(cmd: &mut Command, cwd: Option<&Path>) {
        if let Some(dir) = cwd {
            cmd.current_dir(dir);
        }
    }

    pub async fn run_json(&self, bin: &str, args: &[&str]) -> CliResult<Value> {
        self.run_json_cwd(bin, args, None).await
    }

    pub async fn run_json_cwd(
        &self,
        bin: &str,
        args: &[&str],
        cwd: Option<&Path>,
    ) -> CliResult<Value> {
        let mut full_args: Vec<&str> = Vec::with_capacity(args.len() + 1);
        // Prefer global --json early in argv
        if !args.iter().any(|a| *a == "--json") {
            full_args.push("--json");
        }
        full_args.extend_from_slice(args);

        let output = timeout(self.timeout, async {
            let mut cmd = Self::command(bin);
            Self::apply_cwd(&mut cmd, cwd);
            cmd.args(&full_args)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .output()
                .await
        })
        .await
        .map_err(|_| CliError::Timeout(self.timeout))?
        .map_err(|e| CliError::Spawn(e.to_string()))?;

        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

        if !output.status.success() {
            let code = output.status.code().unwrap_or(-1);
            if let Ok(v) = serde_json::from_str::<Value>(&stdout) {
                // Himalaya v3 : exit 3 + JSON utile (listes partielles, receipts…).
                if json_has_usable_payload(&v) {
                    if let Some(errs) = v.get("errors").and_then(|e| e.as_array()) {
                        if !errs.is_empty() {
                            tracing::warn!(
                                exit = code,
                                errors = %errs.len(),
                                "himalaya: résultat partiel (exit {code})"
                            );
                        }
                    }
                    return Ok(v);
                }
                if let Some(msg) = format_himalaya_error(&v) {
                    return Err(CliError::Message(msg));
                }
            }
            let msg = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("commande échouée (code {code})")
            };
            return Err(CliError::Exit { code, stderr: msg });
        }

        if stdout.is_empty() {
            return Ok(Value::Null);
        }

        serde_json::from_str(&stdout).map_err(|e| CliError::Json(format!("{e}: {stdout}")))
    }

    pub async fn run_raw(&self, bin: &str, args: &[&str]) -> CliResult<Vec<u8>> {
        self.run_raw_cwd(bin, args, None).await
    }

    pub async fn run_raw_cwd(
        &self,
        bin: &str,
        args: &[&str],
        cwd: Option<&Path>,
    ) -> CliResult<Vec<u8>> {
        let output = timeout(self.timeout, async {
            let mut cmd = Self::command(bin);
            Self::apply_cwd(&mut cmd, cwd);
            cmd.args(args)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .output()
                .await
        })
        .await
        .map_err(|_| CliError::Timeout(self.timeout))?
        .map_err(|e| CliError::Spawn(e.to_string()))?;

        if !output.status.success() {
            let code = output.status.code().unwrap_or(-1);
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(CliError::Exit { code, stderr });
        }
        Ok(output.stdout)
    }

    pub async fn run_with_stdin(
        &self,
        bin: &str,
        args: &[&str],
        stdin_data: &[u8],
    ) -> CliResult<Value> {
        use tokio::io::AsyncWriteExt;

        let mut full_args: Vec<&str> = Vec::with_capacity(args.len() + 1);
        if !args.iter().any(|a| *a == "--json") {
            full_args.push("--json");
        }
        full_args.extend_from_slice(args);

        let result = timeout(self.timeout, async {
            let mut child = Self::command(bin)
                .args(&full_args)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .map_err(|e| CliError::Spawn(e.to_string()))?;

            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(stdin_data)
                    .await
                    .map_err(|e| CliError::Spawn(e.to_string()))?;
            }

            child
                .wait_with_output()
                .await
                .map_err(|e| CliError::Spawn(e.to_string()))
        })
        .await
        .map_err(|_| CliError::Timeout(self.timeout))??;

        let stdout = String::from_utf8_lossy(&result.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();

        if !result.status.success() {
            let code = result.status.code().unwrap_or(-1);
            if let Ok(v) = serde_json::from_str::<Value>(&stdout) {
                if json_has_usable_payload(&v) {
                    return Ok(v);
                }
                if let Some(msg) = format_himalaya_error(&v) {
                    return Err(CliError::Message(msg));
                }
            }
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            return Err(CliError::Exit { code, stderr: msg });
        }

        if stdout.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&stdout).map_err(|e| CliError::Json(e.to_string()))
    }

}

/// Charge utile Himalaya v3 encore exploitable malgré un exit non-nul (souvent 3).
fn json_has_usable_payload(v: &Value) -> bool {
    let Some(obj) = v.as_object() else {
        return false;
    };
    // Erreur pure : ne pas traiter comme succès partiel.
    if obj.contains_key("error") && !obj.contains_key("envelopes") && !obj.contains_key("id") {
        return false;
    }
    if obj.get("envelopes").and_then(|e| e.as_array()).is_some() {
        return true;
    }
    if obj.get("attachments").and_then(|e| e.as_array()).is_some() {
        return true;
    }
    if obj.get("accounts").and_then(|e| e.as_array()).is_some() {
        return true;
    }
    if obj.get("mailboxes").and_then(|e| e.as_array()).is_some()
        || obj.get("folders").and_then(|e| e.as_array()).is_some()
    {
        return true;
    }
    // message read / write receipts
    if obj.contains_key("text") || obj.contains_key("html") || obj.contains_key("parts") {
        return true;
    }
    if obj.contains_key("id")
        || obj.contains_key("ids")
        || obj.contains_key("count")
        || obj.contains_key("saved")
        || obj.contains_key("sent")
    {
        return true;
    }
    false
}

fn format_himalaya_error(v: &Value) -> Option<String> {
    let err = v.get("error").and_then(|e| e.as_str())?;
    let code = v
        .get("code")
        .and_then(|c| match c {
            Value::String(s) => Some(s.clone()),
            Value::Null => None,
            other => other.as_str().map(str::to_string),
        })
        .filter(|s| !s.is_empty());
    let detail = v
        .get("sources")
        .and_then(|s| s.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .collect::<Vec<_>>()
                .join(" | ")
        })
        .filter(|s| !s.is_empty());
    let mut msg = match code {
        Some(c) => format!("[{c}] {err}"),
        None => err.to_string(),
    };
    if let Some(d) = detail {
        msg.push_str(": ");
        msg.push_str(&d);
    }
    Some(msg)
}
