//! Reproducible end-to-end comparisons on generated fixtures only.
//! Times include the public planning operation, not JSON or filesystem I/O.
use super::*;
use std::time::{Duration, Instant};

fn timed(cache: &PlanCache, v: &Value) -> (u128, Value) {
    let doc = doc(v);
    let stop = Stop::default();
    let start = Instant::now();
    let result = cache.map(doc, &stop).unwrap();
    let us = start.elapsed().as_micros();
    let value = serde_json::to_value(result).unwrap();
    assert_eq!(value["city"]["valid"], true, "{}", value["city"]["issues"]);
    (us, value)
}
fn print(name: &str, mut times: Vec<u128>) {
    times.sort_unstable();
    let len = times.len();
    println!(
        "joint_us {name} n={len} p50={} p95={} max={}",
        times[len.div_ceil(2) - 1],
        times[(len * 95).div_ceil(100) - 1],
        times[len - 1]
    );
}

#[test]
#[ignore = "explicit release timing run, not a unit-test time limit"]
fn native_joint_profile() {
    let base = sample();
    let cache = PlanCache::default();
    let (_, initial) = timed(&cache, &base);
    let town = &initial["city"];
    let summary = &town["joint"];
    let old = summary["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == "r1-tavern")
        .unwrap();
    let mut local = base.clone();
    let target = if old["doors"][0]["face"] == "+X" {
        "-Z"
    } else {
        "+X"
    };
    action(&mut local, town, 1, "facing", json!(target));
    let (_, reference) = timed(&PlanCache::default(), &local);
    let mut cold = vec![];
    let mut warm = vec![];
    let mut edits = vec![];
    let mut cancelled = vec![];
    let mut outputs = vec![];
    println!(
        "joint_profile variants={} rules={} seed={} input={} status={}",
        summary["alternatives"].as_array().unwrap().len(),
        summary["rules"],
        base["seed"],
        summary["digest"],
        summary["alternatives"][0]["metrics"]
    );
    for _ in 0..20 {
        let (t, a) = timed(&PlanCache::default(), &base);
        cold.push(t);
        let (t, b) = timed(&cache, &base);
        warm.push(t);
        assert_eq!(b["stats"]["reusedPages"], 64);
        for key in ["city", "columns", "materials", "roads", "nature", "details"] {
            assert_eq!(a[key], b[key], "warm/cold {key}");
            assert_eq!(initial[key], a[key], "nondeterministic {key}");
        }
        let edit = PlanCache::default();
        timed(&edit, &base);
        let (t, c) = timed(&edit, &local);
        edits.push(t);
        assert_eq!(
            c["city"], reference["city"],
            "local action diverged on cache"
        );
        let input = doc(&base);
        let stop = Stop::default();
        let start = Instant::now();
        let result = cache.blueprint(input, &stop).unwrap();
        outputs.push(start.elapsed().as_micros());
        assert!(!result.palette.is_empty());
        let stop = Stop::default();
        let token = stop.clone();
        let (tx, rx) = std::sync::mpsc::sync_channel(0);
        let task = std::thread::spawn(move || {
            let plan = doc(&sample());
            tx.send(()).unwrap();
            PlanCache::default().map(plan, &token).err()
        });
        rx.recv().unwrap();
        std::thread::sleep(Duration::from_millis(5));
        let start = Instant::now();
        stop.cancel();
        let error = task
            .join()
            .unwrap()
            .expect("a second planner should observe cancellation");
        cancelled.push(start.elapsed().as_micros());
        assert!(error.contains("已取消"), "{error}");
    }
    print("cold", cold);
    print("warm", warm);
    print("turn_tavern", edits);
    print("build_copy", outputs);
    print("cancel", cancelled);
}
