fn main() {
    let preview = owf_session::voxels::preview(&[0]).expect("demo preview error");
    println!("{}", serde_json::to_string(&preview).unwrap());
}
