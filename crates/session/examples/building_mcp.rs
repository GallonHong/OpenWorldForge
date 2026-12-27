//! Local MCP stdio reference host for a bounded Java shop or operator-bound Riverbend frame.
//! No tools accept paths or approvals. The optional review directory belongs to the operator.
use owf_session::editing::{Action, Editor, Status, building::Request};
use owf_world::tools::Box3i;
use serde_json::{Value as Json, json};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, BufRead, Write},
    path::PathBuf,
    time::{Duration, Instant},
};

const VERSION: &str = "2025-11-25";
const LIMIT: usize = 256 * 1024;
const MIN: [i32; 3] = [-18, 64, -2];
const MAX: [i32; 3] = [-13, 67, 4];
const FLOOR: [i32; 3] = [-13, 64, 4];
const SCHEMA: &str = include_str!("../../../contracts/building-request.schema.json");

fn shop() -> (Editor, Status) {
    let header = serde_json::to_vec(&json!({"size":[6,4,7],"offset":MIN,"entities":[],
        "palette":[{"id":"minecraft:air"},{"id":"minecraft:stone"}]}))
    .unwrap();
    let mut frame = b"OWS1".to_vec();
    frame.extend((header.len() as u32).to_le_bytes());
    frame.extend(header);
    for _ in 0..6 * 4 * 7 {
        frame.extend(1u16.to_le_bytes());
    }
    // Opaque source stub, as in the manual contract test. No file export from this host.
    frame.extend([31, 139, 8, 0]);
    let (editor, p) = Editor::open(frame, i32::MIN, i32::MAX).unwrap();
    (editor, p.edit.unwrap())
}

struct Pending {
    id: String,
    request: Json,
    response: Json,
    review: Vec<u8>,
    created: Instant,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RiverRequest {
    request_id: String,
    base_revision: u32,
    dependency_revision: u64,
    order: owf_session::editing::district::Order,
    preset: owf_session::editing::district::Preset,
    max_changed_cells: usize,
}
enum Recipe {
    Shop(Request),
    River(RiverRequest),
}
struct Host {
    river: bool,
    editor: Editor,
    state: Status,
    review_dir: Option<PathBuf>,
    ttl: Duration,
    pending: Option<Pending>,
    seen: BTreeMap<String, Json>,
    receipts: BTreeMap<String, Json>,
}
fn error(code: &str, message: &str) -> Json {
    json!({"code":code,"message":message})
}
type Outcome = Result<Json, Json>;

impl Host {
    fn finish(&mut self, action: Action) -> Result<(), Json> {
        self.state = self
            .editor
            .run(self.state.token, action)
            .map_err(|e| error("SESSION", e))?
            .edit
            .unwrap();
        self.pending = None;
        Ok(())
    }
    fn expire(&mut self) -> Result<(), Json> {
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.created.elapsed() >= self.ttl)
        {
            self.finish(Action::Cancel)?;
        }
        Ok(())
    }
    fn stage(&mut self, args: Json) -> Outcome {
        let (key, recipe) = if self.river {
            let request: RiverRequest = serde_json::from_value(args.clone())
                .map_err(|_| error("INVALID_REQUEST", "街区请求字段无效"))?;
            if !(1..=128).contains(&request.request_id.len())
                || !(1..=8192).contains(&request.max_changed_cells)
            {
                return Err(error("INVALID_REQUEST", "街区编号或预算无效"));
            }
            (request.request_id.clone(), Recipe::River(request))
        } else {
            let request: Request = serde_json::from_value(args.clone())
                .map_err(|_| error("INVALID_REQUEST", "建筑请求结构无效"))?;
            (request.request_id.clone(), Recipe::Shop(request))
        };
        if let Some(previous) = self.seen.get(&key) {
            if previous != &args {
                return Err(error("OP_ID_CONFLICT", "此请求编号已绑定其他内容"));
            }
            return self
                .pending
                .as_ref()
                .filter(|p| p.request == args)
                .map(|p| p.response.clone())
                .ok_or_else(|| error("STALE_CONTEXT", "旧预览已结束，请使用新的请求编号"));
        }
        if self.seen.len() >= 128 {
            return Err(error("BUDGET", "本次测试会话已达请求上限"));
        }
        let view = match recipe {
            Recipe::River(r) => {
                use owf_session::editing::district::{Request, Trigger};
                let op = Request {
                    project: r.base_revision,
                    dependencies: r.dependency_revision,
                    order: r.order,
                    preset: r.preset,
                    trigger: Trigger::McpRequest,
                    budget: r.max_changed_cells,
                    road: None,
                    street: None,
                };
                self.editor
                    .run(self.state.token, Action::District { op: Box::new(op) })
                    .map_err(|e| error("SESSION", e))?
            }
            Recipe::Shop(request) => self
                .editor
                .preview_building(
                    self.state.token,
                    Box3i::new(MIN, MAX).unwrap(),
                    &[Box3i::new(MIN, FLOOR).unwrap()],
                    request,
                )
                .map_err(|e| json!(e))?,
        };
        self.state = view.edit.unwrap();
        let project = if self.river { "riverbend" } else { "shop" };
        let id = format!(
            "{project}-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            self.seen.len()
        );
        let mut response = json!({"requestId":key,"baseRevision":self.state.revision,"previewId":id,
            "changed":self.state.pending,"warnings":[]});
        if self.river {
            response["district"] = json!(&self.state.district);
        }
        let review = serde_json::to_vec_pretty(
            &json!({"project":project,"request":args,"preview":response}),
        )
        .unwrap();
        if let Some(dir) = &self.review_dir
            && fs::write(dir.join(format!("{id}.json")), &review).is_err()
        {
            self.finish(Action::Cancel)?;
            return Err(error("REVIEW", "无法建立独立审批记录"));
        }
        self.seen.insert(key, args.clone());
        self.pending = Some(Pending {
            id,
            request: args,
            response: response.clone(),
            review,
            created: Instant::now(),
        });
        Ok(response)
    }
    fn call(&mut self, name: &str, args: Json) -> Outcome {
        self.expire()?;
        let invalid = || error("INVALID_REQUEST", "参数无效");
        let fields = args.as_object().ok_or_else(invalid)?;
        if name == "building_context" && fields.is_empty() {
            if self.river {
                return Ok(
                    json!({"project":"riverbend","revision":self.state.revision,"dependencies":u64::from(self.state.revision)+1,
                "pending":self.state.pending,"reviewEnabled":self.review_dir.is_some(),"previewTtlMs":self.ttl.as_millis()}),
                );
            }
            return Ok(json!({"project":"shop","selection":{"min":MIN,"max":MAX},
              "protected":[{"min":MIN,"max":FLOOR}],"revision":self.state.revision,
              "pending":self.state.pending,"reviewEnabled":self.review_dir.is_some(),
              "previewTtlMs":self.ttl.as_millis()}));
        }
        if name == "building_preview" {
            return self.stage(args);
        }
        let id = args["previewId"].as_str().ok_or_else(invalid)?;
        let stale = || error("STALE_CONTEXT", "没有匹配的有效预览");
        if name == "building_cancel" && fields.len() == 1 {
            if !self.pending.as_ref().is_some_and(|p| p.id == id) {
                return Err(stale());
            }
            self.finish(Action::Cancel)?;
            return Ok(json!({"cancelled":id,"revision":self.state.revision}));
        }
        if name != "building_commit" || fields.len() != 2 {
            return Err(invalid());
        }
        let op = args["opId"]
            .as_str()
            .filter(|v| (1..=128).contains(&v.chars().count()))
            .ok_or_else(invalid)?;
        if let Some(result) = self.receipts.get(op) {
            if result["previewId"] != id {
                return Err(error("OP_ID_CONFLICT", "提交编号冲突"));
            }
            return Ok(result.clone());
        }
        let pending = self
            .pending
            .as_ref()
            .filter(|p| p.id == id)
            .ok_or_else(stale)?;
        let denied = || error("APPROVAL_REQUIRED", "未获得独立宿主对本次预览的批准");
        let dir = self.review_dir.as_ref().ok_or_else(denied)?;
        let file = dir.join(format!("{}.approved", pending.id));
        if fs::metadata(&file).map_err(|_| denied())?.len() != pending.review.len() as u64
            || fs::read(&file).map_err(|_| denied())? != pending.review
        {
            return Err(denied());
        }
        let count = self.state.pending;
        self.expire()?;
        if self.pending.is_none() {
            return Err(stale());
        }
        self.finish(Action::Commit)?;
        let receipt =
            json!({"previewId":id,"opId":op,"changed":count,"revision":self.state.revision});
        self.receipts.insert(op.into(), receipt.clone());
        Ok(receipt)
    }
}

fn tools(river: bool) -> Json {
    let id = json!({"type":"string","minLength":1,"maxLength":128});
    let mut list = json!({"tools":[
        {"name":"building_context","description":"读取测试商铺的范围、保护区、修订与待确认数量","inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"building_preview","description":"生成唯一候选，预览不写入。修改内容时换用新 requestId","inputSchema":serde_json::from_str::<Json>(SCHEMA).unwrap()},
        {"name":"building_cancel","description":"取消指定预览","inputSchema":{"type":"object","properties":{"previewId":id},"required":["previewId"],"additionalProperties":false}},
        {"name":"building_commit","description":"仅在外部宿主已批准同一候选时提交，重试沿用 opId","inputSchema":{"type":"object","properties":{"previewId":id,"opId":id},"required":["previewId","opId"],"additionalProperties":false}}
    ]});
    if river {
        for tool in list["tools"].as_array_mut().unwrap() {
            let label = tool["name"]
                .as_str()
                .unwrap()
                .replace("building_", "district_");
            tool["name"] = json!(label);
        }
        list["tools"][0]["description"] = json!("读取河湾镇工程与依赖修订，限固定桥面和两端引道");
        list["tools"][1]["description"] =
            json!("只预览河湾镇道路切换。必须核对差异并由外部操作者审批，不能提交路径或方块列表。");
        list["tools"][1]["inputSchema"] = serde_json::from_str::<Json>(include_str!(
            "../../../contracts/district-request.schema.json"
        ))
        .unwrap();
    }
    list
}
fn rpc_error(id: &Json, code: i32, message: &str) -> Json {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
#[derive(PartialEq)]
enum Phase {
    Start,
    Negotiated,
    Ready,
}
fn dispatch(host: &mut Host, phase: &mut Phase, msg: Json) -> Option<Json> {
    let id = &msg["id"];
    let method = msg["method"].as_str();
    if msg["jsonrpc"] != "2.0"
        || method.is_none()
        || (msg.get("id").is_some() && !id.is_string() && !id.is_i64() && !id.is_u64())
    {
        return Some(rpc_error(&Json::Null, -32600, "Invalid request"));
    }
    let params = &msg["params"];
    if msg.get("id").is_none() {
        if method == Some("notifications/initialized") && *phase == Phase::Negotiated {
            *phase = Phase::Ready
        }
        return None;
    }
    let invalid = || Some(rpc_error(id, -32602, "Invalid params"));
    let result = match method? {
        "initialize" if *phase == Phase::Start => {
            if !params["protocolVersion"].is_string()
                || !params["capabilities"].is_object()
                || !params["clientInfo"]["name"].is_string()
                || !params["clientInfo"]["version"].is_string()
            {
                return invalid();
            }
            *phase = Phase::Negotiated;
            json!({"protocolVersion":VERSION,"capabilities":{"tools":{"listChanged":false}},
                "serverInfo":{"name":"owf-shop","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "initialize" => return Some(rpc_error(id, -32600, "Already initialized")),
        _ if *phase != Phase::Ready => return Some(rpc_error(id, -32002, "Not initialized")),
        "tools/list" => tools(host.river),
        "tools/call" => {
            let Some(name) = params["name"].as_str() else {
                return invalid();
            };
            let normalized;
            let name = if host.river {
                let Some(kind) = name.strip_prefix("district_") else {
                    return invalid();
                };
                normalized = format!("building_{kind}");
                normalized.as_str()
            } else {
                name
            };
            if !matches!(
                name,
                "building_context" | "building_preview" | "building_cancel" | "building_commit"
            ) {
                return invalid();
            }
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let request_id = args["requestId"].clone();
            let outcome = host.call(name, args);
            let failed = outcome.is_err();
            let data =
                outcome.unwrap_or_else(|error| json!({"requestId":request_id,"error":error}));
            json!({"isError":failed,"content":[{"type":"text","text":data.to_string()}],"structuredContent":data})
        }
        _ => return Some(rpc_error(id, -32601, "Method not found")),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut dir = None;
    let mut frame = None;
    let mut ttl = Duration::from_secs(300);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--review-dir" => dir = Some(PathBuf::from(args.next().ok_or("missing directory")?)),
            "--riverbend-frame" => {
                frame = Some(PathBuf::from(args.next().ok_or("missing host frame")?));
            }
            "--ttl-ms" => {
                ttl = Duration::from_millis(
                    args.next()
                        .ok_or("missing timeout")?
                        .parse::<u64>()?
                        .clamp(1, 300_000),
                )
            }
            _ => return Err("unknown argument".into()),
        }
    }
    if let Some(path) = &dir {
        fs::create_dir(path)?;
    }
    let river = frame.is_some();
    let (editor, state) = if let Some(path) = frame {
        let meta = fs::metadata(&path)?;
        if !meta.is_file() || meta.len() > 16 * 1024 * 1024 {
            return Err("invalid district frame size".into());
        }
        let bytes = fs::read(path)?;
        if !bytes.starts_with(b"OWS1") {
            return Err("expected a host-generated schematic frame".into());
        }
        let (e, p) = Editor::open(bytes, i32::MIN, i32::MAX)?;
        (e, p.edit.ok_or("district frame is not editable")?)
    } else {
        shop()
    };
    let mut host = Host {
        river,
        editor,
        state,
        review_dir: dir,
        ttl,
        pending: None,
        seen: BTreeMap::new(),
        receipts: BTreeMap::new(),
    };
    let mut phase = Phase::Start;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let n = std::io::Read::take(&mut input, (LIMIT + 1) as u64).read_until(b'\n', &mut buf)?;
        if n == 0 {
            break;
        }
        let reply = if n > LIMIT {
            if !buf.ends_with(b"\n") {
                input.skip_until(b'\n')?;
            }
            Some(rpc_error(&Json::Null, -32600, "Frame too large"))
        } else if let Ok(msg) = serde_json::from_slice(&buf) {
            dispatch(&mut host, &mut phase, msg)
        } else {
            Some(rpc_error(&Json::Null, -32700, "Parse error"))
        };
        if let Some(value) = reply {
            writeln!(output, "{value}")?;
            output.flush()?;
        }
    }
    Ok(())
}
