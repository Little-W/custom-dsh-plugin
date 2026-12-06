use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const MAX_INPUT: u64 = 131_072;
const MAX_OUTPUT: usize = 65_536;
const MAX_SESSIONS: usize = 2048;
const IDLE: Duration = Duration::from_secs(1800);

#[derive(Default)]
struct Session { agents: BTreeSet<String>, touched: Option<Instant> }

fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 8192).ok_or_else(|| format!("invalid {key}"))
}
fn identity<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    let value = text(v, key)?;
    if value.len() > 256 { return Err(format!("invalid {key}")); }
    Ok(value)
}
fn manager() -> Result<(), String> {
    let stdin = io::stdin();
    let mut reader = stdin.lock();
    let mut sessions: BTreeMap<String, Session> = BTreeMap::new();
    let mut active: BTreeMap<String, (String, String)> = BTreeMap::new();
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.by_ref().take(MAX_INPUT + 1).read_line(&mut line).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        if n as u64 > MAX_INPUT || !line.ends_with('\n') { return Err("request too large".into()); }
        let result: Result<(Value, Value), String> = (|| {
            let request: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
            let id = request.get("id").cloned().ok_or("missing id")?;
            let method = text(&request, "method")?;
            let now = Instant::now();
            sessions.retain(|_, s| !s.agents.is_empty() || s.touched.map(|t| now.duration_since(t) < IDLE).unwrap_or(false));
            let result = match method {
                "ping" => json!({"version":1}),
                "agent.attach" => {
                    let session = identity(&request, "session")?;
                    let agent = identity(&request, "agent")?;
                    if !sessions.contains_key(session) && sessions.len() >= MAX_SESSIONS { return Err("session limit reached".into()); }
                    let s = sessions.entry(session.to_owned()).or_default();
                    if !s.agents.contains(agent) && s.agents.len() >= 128 { return Err("agent limit reached".into()); }
                    s.agents.insert(agent.to_owned()); s.touched = Some(now);
                    json!({"active_agents":s.agents.len()})
                },
                "agent.detach" => {
                    let session = identity(&request, "session")?;
                    let agent = identity(&request, "agent")?;
                    if let Some(s) = sessions.get_mut(session) { s.agents.remove(agent); s.touched = Some(now); }
                    json!({"ok":true})
                },
                "session.close" => {
                    let session = identity(&request, "session")?;
                    if active.values().any(|(s, _)| s == session) { return Err("session has active tools".into()); }
                    sessions.remove(session); json!({"ok":true})
                },
                "tool.begin" => {
                    let session = identity(&request, "session")?;
                    let agent = identity(&request, "agent")?;
                    let operation = identity(&request, "operation")?;
                    let known = sessions.get(session).map(|s| s.agents.contains(agent)).unwrap_or(false);
                    if !known { return Err("unknown agent".into()); }
                    if active.contains_key(operation) { return Err("operation already active".into()); }
                    if active.len() >= 32 || active.values().filter(|(s,_)| s == session).count() >= 8 || active.values().filter(|(s,a)| s == session && a == agent).count() >= 4 { return Err("tool concurrency limit reached".into()); }
                    active.insert(operation.to_owned(), (session.to_owned(), agent.to_owned()));
                    json!({"active":active.len()})
                },
                "tool.end" => {
                    let session = identity(&request, "session")?;
                    let agent = identity(&request, "agent")?;
                    let operation = identity(&request, "operation")?;
                    if active.get(operation).map(|(s,a)| s == session && a == agent).unwrap_or(false) { active.remove(operation); }
                    json!({"active":active.len()})
                },
                "stats" => json!({"sessions":sessions.len(),"agents":sessions.values().map(|s| s.agents.len()).sum::<usize>(),"active_tools":active.len()}),
                _ => return Err("unknown method".into()),
            };
            Ok((id, result))
        })();
        let output = match result { Ok((id, value)) => json!({"id":id,"ok":true,"value":value}), Err(e) => { let id = serde_json::from_str::<Value>(&line).ok().and_then(|v| v.get("id").cloned()); json!({"id":id,"ok":false,"error":e}) } };
        println!("{}", output);
        io::stdout().flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn bounded_stream<R: Read>(mut input: R) -> (Vec<u8>, bool) {
    let mut output = Vec::with_capacity(MAX_OUTPUT);
    let mut bytes = [0u8; 8192];
    let mut truncated = false;
    loop { match input.read(&mut bytes) {
        Ok(0) | Err(_) => break,
        Ok(n) => { let room = MAX_OUTPUT.saturating_sub(output.len()); output.extend_from_slice(&bytes[..n.min(room)]); truncated |= n > room; }
    }}
    (output, truncated)
}
fn exec(program: &str, args: &[&str], cwd: &Path) -> Result<Value, String> {
    let mut child = Command::new(program).args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().ok_or("missing stdout")?;
    let stderr = child.stderr.take().ok_or("missing stderr")?;
    let out = thread::spawn(move || bounded_stream(stdout));
    let err = thread::spawn(move || bounded_stream(stderr));
    let status = child.wait().map_err(|e| e.to_string())?;
    let (stdout, out_truncated) = out.join().map_err(|_| "stdout reader failed")?;
    let (stderr, err_truncated) = err.join().map_err(|_| "stderr reader failed")?;
    Ok(json!({"exit_code":status.code(),"stdout":String::from_utf8_lossy(&stdout),"stderr":String::from_utf8_lossy(&stderr),"truncated":out_truncated || err_truncated}))
}

fn read_window(path: &Path, offset: u64, limit: u64) -> Result<Value, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut reader = io::BufReader::new(file);
    let mut line = Vec::new();
    let mut total = 0u64;
    let mut lines = Vec::new();
    let mut bytes = 0usize;
    let mut truncated = false;
    let mut has_data = false;
    loop {
        let buffer = reader.fill_buf().map_err(|e| e.to_string())?;
        if buffer.is_empty() { break; }
        let end = buffer.iter().position(|&b| b == b'\n');
        let used = end.map(|i| i + 1).unwrap_or(buffer.len());
        let part = &buffer[..end.unwrap_or(used)];
        if part.contains(&0) { return Err("binary file".into()); }
        has_data |= !part.is_empty();
        let capacity = 8004usize.saturating_sub(line.len());
        line.extend_from_slice(&part[..part.len().min(capacity)]);
        reader.consume(used);
        if end.is_some() {
            total += 1;
            collect_line(&line, total, offset, limit, &mut lines, &mut bytes, &mut truncated);
            line.clear(); has_data = false;
        }
    }
    if has_data {
        total += 1;
        collect_line(&line, total, offset, limit, &mut lines, &mut bytes, &mut truncated);
    }
    if offset > total && !(total == 0 && offset == 1) { return Err(format!("offset {offset} is out of range ({} lines)", total)); }
    Ok(json!({"lines":lines,"totalLines":total,"truncated":truncated}))
}

fn collect_line(raw: &[u8], number: u64, offset: u64, limit: u64, lines: &mut Vec<Value>, bytes: &mut usize, truncated: &mut bool) {
    if number < offset || number >= offset.saturating_add(limit) || *truncated { return; }
    let text = String::from_utf8_lossy(raw);
    let text = text.strip_suffix('\r').unwrap_or(&text);
    let mut utf16 = 0usize;
    let mut end = text.len();
    for (i, c) in text.char_indices() {
        let next = utf16 + c.len_utf16();
        if next > 2000 { end = i; break; }
        utf16 = next;
    }
    let value = if end < text.len() { format!("{}... (line truncated to 2000 chars)", &text[..end]) } else { text.to_owned() };
    let size = value.len() + usize::from(!lines.is_empty());
    if *bytes + size > 50 * 1024 { *truncated = true; return; }
    *bytes += size;
    lines.push(json!({"number":number,"text":value}));
}

fn search(req: &Value, cwd: &Path, grep: bool) -> Result<Value, String> {
    let program = text(req, "rg")?;
    if !Path::new(program).is_absolute() { return Err("invalid search executable".into()); }
    let args = req.get("args").and_then(Value::as_array).ok_or("invalid search arguments")?;
    if args.len() > 256 { return Err("too many search arguments".into()); }
    let args: Vec<&str> = args.iter().map(|v| v.as_str().ok_or("invalid search argument")).collect::<Result<_, _>>()?;
    let mut child = Command::new(program).arg("--no-config").args(args).current_dir(cwd)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let stderr = child.stderr.take().ok_or("missing stderr")?;
    let errors = thread::spawn(move || bounded_stream(stderr));
    let mut reader = io::BufReader::new(child.stdout.take().ok_or("missing stdout")?);
    let mut line = Vec::new();
    let mut results = Vec::new();
    let mut raw_bytes = 0usize;
    let mut failure = None;
    loop {
        line.clear();
        let n = reader.by_ref().take(20_000_001).read_until(b'\n', &mut line).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        raw_bytes = raw_bytes.saturating_add(n);
        if raw_bytes > 20_000_000 { failure = Some("search output exceeded 20000000 bytes".to_owned()); break; }
        if grep {
            let item: Value = match serde_json::from_slice(&line) { Ok(value) => value, Err(error) => { failure = Some(format!("invalid search output: {error}")); break; } };
            if item["type"] != "match" { continue; }
            let data = &item["data"];
            let Some(path) = data["path"]["text"].as_str() else { failure = Some("invalid search path".into()); break; };
            let Some(number) = data["line_number"].as_u64() else { failure = Some("invalid search line".into()); break; };
            let text = data["lines"]["text"].as_str().map(|s| s.strip_suffix('\n').unwrap_or(s).strip_suffix('\r').unwrap_or(s.strip_suffix('\n').unwrap_or(s))).unwrap_or("(line is not valid UTF-8)");
            results.push(json!({"path":path,"lineNumber":number,"line":text}));
        } else {
            let text = String::from_utf8_lossy(&line);
            let text = text.strip_suffix('\n').unwrap_or(&text);
            if !text.is_empty() { results.push(json!(text)); }
        }
    }
    if failure.is_some() { let _ = child.kill(); }
    let status = child.wait().map_err(|e| e.to_string())?;
    let (stderr, _) = errors.join().map_err(|_| "search stderr failed")?;
    if let Some(error) = failure { return Err(error); }
    let code = status.code().ok_or("search process terminated by signal")?;
    if code != 0 && code != 1 { return Err(format!("search failed: {}", String::from_utf8_lossy(&stderr))); }
    Ok(json!({"results":results}))
}
fn worker(req: &Value) -> Result<Value, String> {
    let method = text(req,"method")?;
    let cwd = PathBuf::from(text(req,"cwd")?);
    if !cwd.is_absolute() || !cwd.is_dir() { return Err("invalid working directory".into()); }
    match method {
        "search_glob" => search(req, &cwd, false),
        "search_grep" => search(req, &cwd, true),
        "read_window" => {
            let offset = req.get("offset").and_then(Value::as_u64).unwrap_or(1);
            let limit = req.get("limit").and_then(Value::as_u64).unwrap_or(2000);
            if offset == 0 || limit == 0 || limit > 2000 { return Err("invalid read window".into()); }
            read_window(&cwd.join(text(req,"path")?), offset, limit)
        },
        "exec_command" => exec("/bin/sh", &["-c", text(req,"command")?], &cwd),
        "read_file" => {
            let file = cwd.join(text(req,"path")?);
            let offset = req.get("offset").and_then(Value::as_u64).unwrap_or(1);
            let limit = req.get("limit").and_then(Value::as_u64).unwrap_or(200).min(2000);
            if offset == 0 || limit == 0 { return Err("offset and limit must be positive".into()); }
            let f = std::fs::File::open(file).map_err(|e| e.to_string())?;
            let mut reader = io::BufReader::new(f).take(8 * 1024 * 1024);
            let mut content = Vec::new(); let mut line = Vec::new(); let mut current = 0u64; let mut truncated = false;
            loop {
                line.clear(); let n = reader.read_until(b'\n', &mut line).map_err(|e| e.to_string())?;
                if n == 0 { break; } current += 1;
                if line.contains(&0) { return Err("binary file".into()); }
                if current >= offset && current < offset.saturating_add(limit) {
                    let room = MAX_OUTPUT.saturating_sub(content.len()); content.extend_from_slice(&line[..line.len().min(room)]);
                    if line.len() > room { truncated = true; break; }
                }
                if current >= offset.saturating_add(limit) { truncated = true; break; }
            }
            if reader.limit() == 0 { truncated = true; }
            Ok(json!({"text":String::from_utf8_lossy(&content),"offset":offset,"truncated":truncated}))
        },
        "list_dir" => {
            let path = cwd.join(text(req,"path")?);
            let mut items = Vec::new(); let mut truncated = false;
            for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                if items.len() >= 1000 { truncated = true; break; }
                let kind = entry.file_type().map_err(|e| e.to_string())?;
                items.push(json!({"name":entry.file_name().to_string_lossy(),"type":if kind.is_dir(){"directory"}else if kind.is_symlink(){"symlink"}else{"file"}}));
            }
            items.sort_by(|a,b| a["name"].as_str().cmp(&b["name"].as_str()));
            Ok(json!({"items":items,"truncated":truncated}))
        },
        "grep_files" => {
            let rg = text(req,"rg")?; if !Path::new(rg).is_absolute() { return Err("invalid search executable".into()); }
            let pattern = text(req,"pattern")?; let path = text(req,"path")?;
            exec(rg, &["--no-config", "--line-number", "--no-heading", "--color=never", "--", pattern, path], &cwd)
        },
        _ => Err("unknown method".into())
    }
}
fn main() {
    if std::env::args().nth(1).as_deref() == Some("version") {
        println!("dsh-codex-rust-kernel 1");
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("exec") {
        let mut args = std::env::args_os().skip(2);
        let Some(program) = args.next() else { eprintln!("missing executable"); std::process::exit(2); };
        match Command::new(program).args(args).status() {
            Ok(status) => propagate_status(status),
            Err(error) => { eprintln!("{error}"); std::process::exit(127); }
        }
    }
    if std::env::args().nth(1).as_deref() == Some("shell") {
        let Some(command) = std::env::args().nth(2) else { eprintln!("missing command"); std::process::exit(2); };
        match Command::new("/bin/bash").args(["-c", &command]).status() {
            Ok(status) => propagate_status(status),
            Err(error) => { eprintln!("{error}"); std::process::exit(127); }
        }
    }
    let result = if std::env::args().nth(1).as_deref() == Some("manager") { manager() } else {
        let mut input = String::new();
        match io::stdin().take(MAX_INPUT + 1).read_to_string(&mut input) {
            Ok(n) if n as u64 <= MAX_INPUT => {
                let result = serde_json::from_str::<Value>(&input).map_err(|e| e.to_string()).and_then(|v| worker(&v));
                match result { Ok(value) => println!("{}",json!({"ok":true,"value":value})), Err(error) => println!("{}",json!({"ok":false,"error":error})) }
                Ok(())
            },
            _ => Err("invalid input".into()),
        }
    };
    if let Err(e) = result { eprintln!("{e}"); std::process::exit(1); }
}

fn propagate_status(status: std::process::ExitStatus) -> ! {
    use std::os::unix::process::ExitStatusExt;
    if let Some(code) = status.code() { std::process::exit(code); }
    if let Some(signal_number) = status.signal() {
        extern "C" { fn signal(sig: i32, handler: usize) -> usize; fn raise(sig: i32) -> i32; }
        unsafe { signal(signal_number, 0); raise(signal_number); }
        std::process::exit(128 + signal_number);
    }
    std::process::exit(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_and_lists_bounded_files() {
        let root = std::env::temp_dir().join(format!("dsh-rust-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("sample.txt"), "one\ntwo\nthree\n").unwrap();
        let cwd = root.to_str().unwrap();
        let value = worker(&json!({"method":"read_file","cwd":cwd,"path":"sample.txt","offset":2,"limit":1})).unwrap();
        assert_eq!(value["text"], "two\n");
        assert_eq!(value["truncated"], true);
        let value = worker(&json!({"method":"read_window","cwd":cwd,"path":"sample.txt","offset":2,"limit":1})).unwrap();
        assert_eq!(value["totalLines"], 3);
        assert_eq!(value["lines"][0]["text"], "two");
        std::fs::write(root.join("long.txt"), format!("{}\nend", "a".repeat(12_000_000))).unwrap();
        let value = worker(&json!({"method":"read_window","cwd":cwd,"path":"long.txt","offset":2,"limit":1})).unwrap();
        assert_eq!(value["totalLines"], 2);
        assert_eq!(value["lines"][0]["text"], "end");
        let listing = worker(&json!({"method":"list_dir","cwd":cwd,"path":"."})).unwrap();
        assert!(listing["items"].as_array().unwrap().iter().any(|entry| entry["name"] == "sample.txt"));
        std::fs::write(root.join("binary"), b"a\0b").unwrap();
        assert!(worker(&json!({"method":"read_file","cwd":cwd,"path":"binary"})).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn shell_reports_exit_and_bounds_output() {
        let cwd = std::env::temp_dir();
        let result = worker(&json!({"method":"exec_command","cwd":cwd,"command":"printf 'hello'; exit 7"})).unwrap();
        assert_eq!(result["stdout"], "hello");
        assert_eq!(result["exit_code"], 7);
        let result = bounded_stream(&vec![b'x'; MAX_OUTPUT + 100][..]);
        assert_eq!(result.0.len(), MAX_OUTPUT);
        assert!(result.1);
    }

    #[test]
    fn parses_search_output() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("dsh-search-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let rg = root.join("rg");
        std::fs::write(&rg, "#!/bin/sh\nprintf '%s\\n' '{\"type\":\"match\",\"data\":{\"path\":{\"text\":\"sample.txt\"},\"line_number\":2,\"lines\":{\"text\":\"found\\n\"}}}'\n").unwrap();
        std::fs::set_permissions(&rg, std::fs::Permissions::from_mode(0o755)).unwrap();
        let value = worker(&json!({"method":"search_grep","cwd":root,"rg":rg,"args":["--json"]})).unwrap();
        assert_eq!(value["results"][0], json!({"path":"sample.txt","lineNumber":2,"line":"found"}));
        std::fs::remove_dir_all(root).unwrap();
    }
}
