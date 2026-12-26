//! One explicit, revocable extraction or planning grant. The adapter speaks MCP on
//! stdio; this private loopback transport accepts one bounded tool call per
//! connection. It has no editor, filesystem or generic Tauri command access.
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io::{ErrorKind, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::ipc::Channel;

const MAX_REQUEST: usize = 256 * 1024;
const MAX_RESULT: usize = 1024 * 1024;
const GRANT: Duration = Duration::from_secs(1800);
const WAIT: Duration = Duration::from_secs(60);
const TICK: Duration = Duration::from_millis(50);
static TOOLS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../../tools/mcp/extraction34-tools.json"
    ))
    .expect("bundled extraction tools")
});

static PLAN_TOOLS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../tools/mcp/plan-tools.json"))
        .expect("bundled planning tools")
});

#[derive(Clone, Copy, PartialEq)]
enum Domain {
    Extraction,
    PlanPreview,
    PlanDraft,
}

fn error(code: &str, message: &str) -> Value {
    json!({"error":{"code":code,"message":message}})
}
fn timestamp(after: Duration) -> u64 {
    (SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        + after)
        .as_millis() as u64
}
fn identifier(value: &Value) -> bool {
    value.as_str().is_some_and(|id| {
        (1..=128).contains(&id.len())
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
    })
}
fn coordinate(v: &Value) -> bool {
    v.as_i64().is_some_and(|n| i32::try_from(n).is_ok())
}
fn valid_arg(kind: &str, v: &Value) -> bool {
    match kind {
        "id" => identifier(v),
        "planVersion" => matches!(v.as_u64(), Some(1..=9_007_199_254_740_991)),
        "planLotAction" => matches!(v.as_str(), Some("skip" | "retry")),
        "planLotId" => v.as_str().is_some_and(|s| {
            (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic())
        }),
        "planId" => v.as_u64().is_some_and(|n| u32::try_from(n).is_ok()),
        "planToggle" => v.is_boolean(),
        "planPlaceKind" => matches!(
            v.as_str(),
            Some("pier" | "fishMarket" | "tavern" | "lookout")
        ),
        "planStyle" => matches!(
            v.as_str(),
            Some("grid" | "waterfront" | "hillside" | "oldtown")
        ),
        "planPaving" => matches!(v.as_str(), Some("stone" | "brick" | "gravel" | "town")),
        "planSpacing" => matches!(v.as_u64(), Some(12..=64)),
        "planLot" => matches!(v.as_u64(), Some(5..=48)),
        "planWidth" => matches!(v.as_u64(), Some(1 | 3 | 5 | 7 | 9 | 11 | 13)),
        "planLine" => v.as_array().is_some_and(|points| {
            (2..=32).contains(&points.len())
                && points.iter().all(|point| {
                    point.as_array().is_some_and(|a| {
                        a.len() == 2 && a.iter().all(|n| matches!(n.as_i64(), Some(-64..=63)))
                    })
                })
        }),
        "planHeight" => matches!(v.as_u64(), Some(1..=80)),
        "planDensity" => matches!(v.as_u64(), Some(0..=100)),
        "planLevel" => matches!(v.as_u64(), Some(40..=120)),
        "planDepth" => matches!(v.as_u64(), Some(1..=32)),
        "offset" | "revision" => v.as_u64().is_some_and(|n| n <= 9_007_199_254_740_991),
        "limit" => matches!(v.as_u64(), Some(1..=100)),
        "pixel" => matches!(v.as_u64(), Some(0..=2047)),
        "view" => matches!(
            v.as_str(),
            Some("front" | "right" | "back" | "left" | "top" | "bottom")
        ),
        "axis" => matches!(v.as_str(), Some("X" | "Y" | "Z")),
        "coordinate" => coordinate(v),
        "pinBudget" => matches!(v.as_u64(), Some(1..=64)),
        "pins" | "extraPins" => v.as_array().is_some_and(|pins| {
            let range = if kind == "pins" { 1..=64 } else { 0..=63 };
            range.contains(&pins.len())
                && pins
                    .iter()
                    .all(|n| matches!(n.as_u64(), Some(1..=1_000_000)))
        }),
        "ids" | "group" => v.as_array().is_some_and(|a| {
            let low = if kind == "group" { 2 } else { 1 };
            (low..=256).contains(&a.len())
                && a.iter().all(identifier)
                && a.iter()
                    .filter_map(Value::as_str)
                    .collect::<std::collections::BTreeSet<_>>()
                    .len()
                    == a.len()
        }),
        "seeds" | "points" | "anchors" | "extraAnchors" => v.as_array().is_some_and(|a| {
            let (low, high) = match kind {
                "seeds" => (1, 32),
                "anchors" => (1, 64),
                "extraAnchors" => (0, 63),
                _ => (1, 4096),
            };
            (low..=high).contains(&a.len())
                && a.iter().all(|p| {
                    p.as_array()
                        .is_some_and(|point| point.len() == 3 && point.iter().all(coordinate))
                })
        }),
        _ => false,
    }
}
fn allowed(name: &str, args: &Value) -> bool {
    available(&TOOLS, name, args)
}
fn available(catalog: &Value, name: &str, args: &Value) -> bool {
    let Some(fields) = catalog.get(name).and_then(|t| t["args"].as_object()) else {
        return false;
    };
    let Some(input) = args.as_object() else {
        return false;
    };
    input.keys().all(|k| fields.contains_key(k))
        && fields.iter().all(|(key, field)| {
            let Some(kind) = field.as_str() else {
                return false;
            };
            match input.get(key) {
                None => kind.ends_with('?'),
                Some(value) => valid_arg(kind.trim_end_matches('?'), value),
            }
        })
        && (input.contains_key("level") == input.contains_key("axis"))
        && (name != "point" || {
            let mut seen = std::collections::BTreeSet::new();
            let limit = args["autoFill"].as_u64().unwrap_or(64) as usize;
            ["positive", "negative", "shared"]
                .into_iter()
                .filter_map(|k| args[k].as_array())
                .flatten()
                .all(|n| seen.insert(n.as_u64()) && seen.len() <= limit)
        })
        && (name != "guide_mask" || {
            let mut seen = std::collections::BTreeSet::new();
            ["positive", "negative", "shared"]
                .into_iter()
                .filter_map(|k| args[k].as_array())
                .flatten()
                .all(|p| {
                    seen.insert([p[0].as_i64(), p[1].as_i64(), p[2].as_i64()]) && seen.len() <= 64
                })
        })
        && (name != "select_by_seeds"
            || args["seeds"].as_array().is_some_and(|a| a.len() == 1)
            || input.contains_key("candidateId"))
}

#[derive(Default)]
pub(crate) struct Bridge(Mutex<Option<Arc<Session>>>);
struct Session {
    domain: Domain,
    scope: String,
    batch_id: String,
    secret: String,
    expires: Instant,
    revoked: AtomicBool,
    clients: AtomicUsize,
    sequence: AtomicU64,
    channel: Channel<Value>,
    pending: Mutex<BTreeMap<u64, mpsc::Sender<Value>>>,
}
impl Session {
    fn active(&self) -> bool {
        !self.revoked.load(Ordering::Acquire) && Instant::now() < self.expires
    }
    fn revoke(&self) {
        // In-flight workers wake within TICK. Keep their sender registered
        // until they can notify the originating UI channel of cancellation.
        if !self.revoked.swap(true, Ordering::AcqRel) && self.domain != Domain::Extraction {
            let _ = self
                .channel
                .send(json!({"scope":self.scope,"name":"__revoked__"}));
        }
    }
    fn route(&self, socket: &TcpStream, request: Value) -> Value {
        if !self.active() || request["token"].as_str() != Some(&self.secret) {
            return error("DENIED", "本机授权已失效或凭据不匹配");
        }
        let name = request["name"].as_str().unwrap_or_default();
        let args = &request["args"];
        let valid = match self.domain {
            Domain::Extraction => allowed(name, args),
            Domain::PlanPreview | Domain::PlanDraft => available(&PLAN_TOOLS, name, args),
        };
        if !request.as_object().is_some_and(|v| v.len() == 3) || !valid {
            return error("INVALID_REQUEST", "未授权的工具或参数无效");
        }
        if self.domain == Domain::PlanPreview && matches!(name, "plan_apply" | "plan_undo") {
            return error("READ_ONLY", "当前授权仅允许规划预览");
        }
        // A reconnect can point at a different job with the same revision
        // and candidate labels. Do not forward a stale command to the UI.
        if args
            .get("batchId")
            .is_some_and(|id| id.as_str() != Some(self.batch_id.as_str()))
        {
            return error("STALE_BATCH", "批次已切换，请重新查询");
        }
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        let until = (Instant::now() + WAIT).min(self.expires);
        let deadline = timestamp(until.saturating_duration_since(Instant::now()));
        {
            let Ok(mut pending) = self.pending.lock() else {
                return error("CLOSED", "连接已关闭");
            };
            if !self.active() {
                return error("REVOKED", "范围已撤销");
            }
            pending.insert(id, tx);
        }
        let call = json!({"scope":self.scope,"id":id,"name":name,"args":args,"deadline":deadline});
        let result = if self.channel.send(call).is_err() {
            error("CLOSED", "提取窗口不可用")
        } else {
            loop {
                if !self.active() {
                    break error("REVOKED", "范围已撤销或到期");
                }
                if Instant::now() >= until {
                    break error("TIMEOUT", "请求超时，请先查批次回执");
                }
                match rx.recv_timeout(TICK) {
                    Ok(value) if self.active() && Instant::now() < until => break value,
                    Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                        break error("EXPIRED", "授权或请求已失效");
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
                // Adapter keeps the duplex connection open while waiting.
                // EOF cancels work, but never rolls back completed library writes.
                if !matches!(socket.peek(&mut [0]),Err(e) if e.kind()==ErrorKind::WouldBlock) {
                    break error("CANCELLED", "客户端已断开");
                }
            }
        };
        if self
            .pending
            .lock()
            .is_ok_and(|mut p| p.remove(&id).is_some())
        {
            let _ = self.channel.send(json!({
                "scope":self.scope, "id":id, "name":"__cancel__",
                "args":{}, "deadline":deadline, "cancelled":true
            }));
        }
        result
    }
    fn serve(&self, mut socket: TcpStream) -> std::io::Result<()> {
        socket.set_nonblocking(false)?;
        socket.set_read_timeout(Some(Duration::from_secs(2)))?;
        socket.set_write_timeout(Some(Duration::from_secs(2)))?;
        let end = Instant::now() + Duration::from_secs(2);
        let mut line = Vec::new();
        let mut buf = [0u8; 4096];
        let reply = loop {
            if Instant::now() >= end || !self.active() {
                return Ok(());
            }
            let n = socket.read(&mut buf)?;
            if n == 0 {
                return Ok(());
            }
            if line.len() + n > MAX_REQUEST {
                break error("LIMIT", "请求超过大小限制");
            }
            line.extend_from_slice(&buf[..n]);
            if !buf[..n].contains(&b'\n') {
                continue;
            }
            let Ok(request) = serde_json::from_slice::<Value>(&line) else {
                break error("INVALID_REQUEST", "请求格式无效");
            };
            socket.set_nonblocking(true)?;
            let value = self.route(&socket, request);
            socket.set_nonblocking(false)?;
            break value;
        };
        let mut bytes = serde_json::to_vec(&reply)?;
        if bytes.len() > MAX_RESULT {
            bytes = serde_json::to_vec(&error("LIMIT", "结果过大，请缩小范围或分页"))?;
        }
        if !self.active() {
            bytes = serde_json::to_vec(&error("EXPIRED", "授权或请求已失效"))?;
        }
        bytes.push(b'\n');
        socket.write_all(&bytes)
    }
    fn run(self: Arc<Self>, listener: TcpListener) {
        while self.active() {
            match listener.accept() {
                Ok((socket, remote)) => {
                    if !remote.ip().is_loopback() || self.clients.load(Ordering::Relaxed) >= 8 {
                        continue;
                    }
                    self.clients.fetch_add(1, Ordering::Relaxed);
                    let child = self.clone();
                    if thread::Builder::new()
                        .spawn(move || {
                            let _ = child.serve(socket);
                            child.clients.fetch_sub(1, Ordering::Relaxed);
                        })
                        .is_err()
                    {
                        self.clients.fetch_sub(1, Ordering::Relaxed);
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => thread::sleep(TICK),
                Err(_) => break,
            }
        }
        self.revoke();
    }
}
impl Drop for Bridge {
    fn drop(&mut self) {
        if let Ok(Some(s)) = self.0.get_mut().map(Option::take) {
            s.revoke();
        }
    }
}

impl Bridge {
    fn open(
        &self,
        scope: String,
        batch_id: String,
        secret: String,
        channel: Channel<Value>,
        domain: Domain,
    ) -> Result<Value, String> {
        if !identifier(&Value::String(batch_id.clone()))
            || scope.len() != 36
            || !scope.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
            || secret.len() != 64
            || !secret.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("需要新建桌面授权".into());
        }
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| "无法启动本机连接")?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "无法配置本机连接")?;
        let port = listener.local_addr().map_err(|_| "本机端口不可用")?.port();
        let mut current = self.0.lock().map_err(|_| "本机连接不可用")?;
        let grant = Arc::new(Session {
            domain,
            scope,
            batch_id,
            secret,
            channel,
            expires: Instant::now() + GRANT,
            revoked: AtomicBool::new(false),
            clients: AtomicUsize::new(0),
            sequence: AtomicU64::new(1),
            pending: Mutex::default(),
        });
        let worker = grant.clone();
        thread::Builder::new()
            .spawn(move || worker.run(listener))
            .map_err(|_| "无法启动本机连接线程")?;
        if let Some(old) = current.replace(grant) {
            old.revoke();
        }
        Ok(json!({"port":port,"expiresAt":timestamp(GRANT)}))
    }
    fn close(&self, scope: &str) -> Result<(), String> {
        let mut current = self.0.lock().map_err(|_| "本机连接不可用")?;
        if current.as_ref().is_some_and(|s| s.scope == scope)
            && let Some(old) = current.take()
        {
            old.revoke();
        }
        Ok(())
    }
    fn reply(&self, scope: &str, id: u64, result: Value) -> Result<(), String> {
        let current = self.0.lock().map_err(|_| "本机连接不可用")?;
        let session = current
            .as_ref()
            .filter(|s| s.scope == scope && s.active())
            .ok_or("范围已过期")?;
        let sender = session
            .pending
            .lock()
            .map_err(|_| "连接不可用")?
            .remove(&id)
            .ok_or("请求已结束")?;
        let value = if result.is_object() {
            result
        } else {
            error("INVALID_RESULT", "工作台返回了无效数据")
        };
        sender.send(value).map_err(|_| "请求已结束".into())
    }
}

#[tauri::command]
pub(crate) fn extraction_mcp_open(
    bridge: tauri::State<'_, Bridge>,
    scope: String,
    batch_id: String,
    secret: String,
    channel: Channel<Value>,
    domain: Option<String>,
) -> Result<Value, String> {
    let domain = match domain.as_deref() {
        None => Domain::Extraction,
        Some("planning-preview") => Domain::PlanPreview,
        Some("planning-draft") => Domain::PlanDraft,
        _ => return Err("未知的桌面授权范围".into()),
    };
    bridge.open(scope, batch_id, secret, channel, domain)
}
#[tauri::command]
pub(crate) fn extraction_mcp_close(
    bridge: tauri::State<'_, Bridge>,
    scope: String,
) -> Result<(), String> {
    bridge.close(&scope)
}
#[tauri::command]
pub(crate) fn extraction_mcp_reply(
    bridge: tauri::State<'_, Bridge>,
    scope: String,
    id: u64,
    result: Value,
) -> Result<(), String> {
    bridge.reply(&scope, id, result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    const SCOPE: &str = "c06b288a-89bb-4430-97c5-ccbc3b0f7ffc";
    fn start(bridge: &Bridge, scope: &str) -> (u16, mpsc::Receiver<Value>) {
        grant(bridge, scope, Domain::Extraction)
    }
    fn grant(bridge: &Bridge, scope: &str, domain: Domain) -> (u16, mpsc::Receiver<Value>) {
        let (tx, rx) = mpsc::channel::<Value>();
        let ch = Channel::new(move |body| {
            tx.send(body.deserialize().unwrap()).unwrap();
            Ok(())
        });
        let meta = bridge
            .open(scope.into(), "batch-a".into(), "f".repeat(64), ch, domain)
            .unwrap();
        (meta["port"].as_u64().unwrap() as u16, rx)
    }
    fn submit(port: u16, token: &str) -> TcpStream {
        let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        writeln!(
            socket,
            "{}",
            json!({"token":token,"name":"list_candidates","args":{}})
        )
        .unwrap();
        socket
    }
    fn read(socket: TcpStream) -> Value {
        let mut line = String::new();
        BufReader::new(socket).read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
    #[test]
    fn planning_grants_isolate_the_draft_and_require_a_versioned_preview() {
        let mut harbor =
            json!({"batchId":"b","revision":1,"regionId":1,"style":"waterfront","landmarks":true});
        assert!(available(&PLAN_TOOLS, "plan_style", &harbor));
        harbor["landmarks"] = json!("false");
        assert!(!available(&PLAN_TOOLS, "plan_style", &harbor));
        let mut sites = json!({"batchId":"b","revision":1,"kind":"fishMarket","limit":100});
        assert!(available(&PLAN_TOOLS, "plan_places", &sites));
        assert!(!allowed("plan_places", &sites));
        sites["kind"] = json!("factory");
        assert!(!available(&PLAN_TOOLS, "plan_places", &sites));
        let valid = json!({"batchId":"batch-a","revision":2,"opId":"save","previewId":"p"});
        assert!(!allowed("plan_apply", &valid));
        assert!(!available(
            &PLAN_TOOLS,
            "plan_apply",
            &json!({"batchId":"batch-a","revision":2,"opId":"save"})
        ));
        assert!(!available(
            &PLAN_TOOLS,
            "plan_context",
            &json!({"path":"/"})
        ));
        let mut road = json!({"batchId":"batch-a","revision":2,"streetId":3,"points":[[-64,0],[63,0]],"width":3});
        assert!(available(&PLAN_TOOLS, "plan_mainline", &road));
        road["points"][0][0] = json!(-65);
        assert!(!available(&PLAN_TOOLS, "plan_mainline", &road));
        road["points"][0][0] = json!(0);
        road["width"] = json!(4);
        assert!(!available(&PLAN_TOOLS, "plan_mainline", &road));
        let bridge = Bridge::default();
        let (port, rx) = grant(&bridge, SCOPE, Domain::PlanPreview);
        assert_eq!(
            read(submit(port, &"f".repeat(64)))["error"]["code"],
            "INVALID_REQUEST"
        );
        let send = |port: u16, args: &Value| {
            let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            writeln!(
                s,
                "{}",
                json!({"token":"f".repeat(64),"name":"plan_apply","args":args})
            )
            .unwrap();
            s
        };
        assert_eq!(read(send(port, &valid))["error"]["code"], "READ_ONLY");
        assert!(rx.try_recv().is_err());
        let (port, mutations) = grant(&bridge, SCOPE, Domain::PlanDraft);
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap()["name"],
            "__revoked__"
        );
        let mut stale = valid.clone();
        stale["batchId"] = json!("old-batch");
        assert_eq!(read(send(port, &stale))["error"]["code"], "STALE_BATCH");
        let socket = send(port, &valid);
        let msg = mutations.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(msg["name"], "plan_apply");
        bridge
            .reply(SCOPE, msg["id"].as_u64().unwrap(), json!({"ok":true}))
            .unwrap();
        assert_eq!(read(socket)["ok"], true);
        bridge.close(SCOPE).unwrap();
        assert_eq!(
            mutations.recv_timeout(Duration::from_secs(2)).unwrap()["name"],
            "__revoked__"
        );
    }

    #[test]
    fn closed_schema_rejects_unknown_or_unversioned_actions() {
        assert!(!allowed("voxel_edit", &json!({})));
        assert!(!allowed("scan_region", &json!({"opId":"a"})));
        assert!(!allowed("list_candidates", &json!({"path":"other"})));
        assert!(!allowed("capture_slice", &json!({"axis":"Y","view":"top"})));
        assert!(!allowed(
            "store_candidates",
            &json!({"batchId":"batch-a","candidateIds":["x","x"],"opId":"s","revision":1})
        ));
        assert!(allowed(
            "select_by_seeds",
            &json!({"batchId":"batch-a","opId":"pick","revision":2,"seeds":[[-17,64,2]]})
        ));
        assert!(!allowed(
            "select_by_seeds",
            &json!({"batchId":"batch-a","opId":"pick","revision":2,"seeds":[[-17,64,2],[1,1,1]]})
        ));
    }
    #[test]
    fn mask_coordinates_are_signed_unique_and_bounded_across_roles() {
        let mut args = json!({"batchId":"trial","revision":2,"opId":"try","positive":[[-1,10,0],[-1,14,0]],"negative":[[-2,9,0]],"shared":[]});
        assert!(allowed("guide_mask", &args));
        for invalid in [
            json!([[-1, 14, 0]]),
            json!([[0, 1, 2], [0, 1, 2]]),
            json!([[-2, 9, 0]]),
            json!([[0, 0.5, 0]]),
            json!((0..62).map(|x| [x, 0, 1]).collect::<Vec<_>>()),
        ] {
            args["shared"] = invalid;
            assert!(!allowed("guide_mask", &args));
        }
    }
    #[test]
    fn numbered_tools_validate_roles_without_xyz_or_approval_fields() {
        assert!(allowed("observe", &json!({})));
        assert!(allowed(
            "observe",
            &json!({"targetId":"p0_1","axis":"Y","level":-64,"view":"bottom"})
        ));
        assert!(!allowed("observe", &json!({"level":-64})));
        assert!(!allowed("observe", &json!({"view":"north"})));
        assert!(allowed(
            "review",
            &json!({"candidateId":"m","targetId":"p0_1","view":"left"})
        ));
        assert!(!allowed("review", &json!({"targetId":"p0_1"})));
        assert!(!allowed(
            "review",
            &json!({"candidateId":"m","confirm":true})
        ));
        let args = json!({"batchId":"b","opId":"id","revision":4,"positive":[1,65536],
            "negative":[2],"shared":[3],"candidateId":"m","targetId":"p0_1","autoFill":4});
        assert!(allowed("point", &args));
        // Sparse source slots can exceed the 65,536 observed-cell budget.
        for key in ["positive", "negative", "shared"] {
            let mut sparse = args.clone();
            sparse[key] = json!([65_537, 1_000_000]);
            sparse["autoFill"] = json!(5);
            assert!(allowed("point", &sparse));
            sparse[key] = json!([1_000_001]);
            assert!(!allowed("point", &sparse));
        }
        let full =
            json!({"batchId":"b","opId":"q","revision":4,"positive":(1..=64).collect::<Vec<_>>()});
        assert!(allowed("point", &full));
        let mut overflow = full;
        overflow["shared"] = json!([65]);
        assert!(!allowed("point", &overflow));
        for (key, value) in [
            ("positive", json!([])),
            ("positive", json!([0])),
            ("positive", json!([1_000_001])),
            ("positive", json!([[1, 2, 3]])),
            ("negative", json!([1])),
            ("shared", json!([2])),
            ("shared", json!([4, 4])),
            ("negative", json!([1.5])),
            ("autoFill", json!(3)),
            ("autoFill", json!(65)),
            ("autoFill", json!(0)),
            ("automatic", json!(false)),
        ] {
            let mut row = args.clone();
            row[key] = value;
            assert!(!allowed("point", &row), "{key}");
        }
    }

    #[test]
    fn every_mutation_requires_the_exact_granted_batch() {
        let bridge = Bridge::default();
        let (port, rx) = start(&bridge, SCOPE);
        for (name, extra) in [
            ("scan_region", json!({})),
            (
                "point",
                json!({"positive":[1],"negative":[65536],"shared":[],"autoFill":2}),
            ),
            ("select_by_seeds", json!({"seeds":[[1,2,3]]})),
            (
                "guide_mask",
                json!({"positive":[[1,2,3]],"negative":[[1,9,3]]}),
            ),
            ("merge_selection", json!({"candidateIds":["a","b"]})),
            (
                "mark_shared",
                json!({"candidateIds":["a","b"],"points":[[1,2,3]]}),
            ),
            (
                "subtract_selection",
                json!({"candidateId":"a","points":[[1,2,3]]}),
            ),
            ("store_candidates", json!({"candidateIds":["a"]})),
            ("stop_batch", json!({})),
            ("undo_batch", json!({})),
        ] {
            let mut args = extra;
            args["revision"] = json!(1);
            args["opId"] = json!("scan-1");
            assert!(!allowed(name, &args));
            args["batchId"] = json!("batch-b");
            assert!(allowed(name, &args));
            let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            writeln!(
                socket,
                "{}",
                json!({"token":"f".repeat(64),"name":name,"args":args})
            )
            .unwrap();
            assert_eq!(read(socket)["error"]["code"], "STALE_BATCH");
        }
        assert!(rx.try_recv().is_err());
    }
    #[test]
    fn live_loopback_authentication_receipts_and_replacement() {
        let bridge = Bridge::default();
        let (port, rx) = start(&bridge, SCOPE);
        assert_eq!(read(submit(port, "incorrect"))["error"]["code"], "DENIED");
        assert!(rx.try_recv().is_err());
        let socket = submit(port, &"f".repeat(64));
        let call = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        let id = call["id"].as_u64().unwrap();
        assert_eq!(call["scope"], SCOPE);
        assert!(call.get("token").is_none());
        assert!(bridge.reply("other", id, json!({})).is_err());
        bridge.reply(SCOPE, id, json!({"revision":4})).unwrap();
        assert_eq!(read(socket)["revision"], 4);
        assert!(bridge.reply(SCOPE, id, json!({})).is_err());
        let socket = submit(port, &"f".repeat(64));
        let late = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        let next = "c06b288a-89bb-4430-97c5-ccbc3b0f7ffd";
        let (_port, _rx) = start(&bridge, next);
        assert!(read(socket)["error"].is_object());
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(3)).unwrap()["cancelled"],
            true
        );
        assert!(
            bridge
                .reply(SCOPE, late["id"].as_u64().unwrap(), json!({}))
                .is_err()
        );
        bridge.close(SCOPE).unwrap();
        assert_eq!(bridge.0.lock().unwrap().as_ref().unwrap().scope, next);
        bridge.close(next).unwrap();
        assert!(bridge.0.lock().unwrap().is_none());
    }
    #[test]
    fn disconnect_abandons_only_the_pending_request() {
        let bridge = Bridge::default();
        let (port, rx) = start(&bridge, SCOPE);
        let socket = submit(port, &"f".repeat(64));
        let first = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        drop(socket);
        let cancel = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(cancel["cancelled"], true);
        assert_eq!(cancel["id"], first["id"]);
        let socket = submit(port, &"f".repeat(64));
        let next = rx.recv_timeout(Duration::from_secs(3)).unwrap();
        bridge
            .reply(
                SCOPE,
                next["id"].as_u64().unwrap(),
                json!({"large":"a".repeat(MAX_RESULT)}),
            )
            .unwrap();
        assert_eq!(read(socket)["error"]["code"], "LIMIT");
    }
}
