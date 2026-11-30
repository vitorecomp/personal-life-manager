// `sqlx::migrate!` (src/migrate.rs) embeds backend/migrations/ at compile time. Edits to an existing
// migration already trigger a rebuild, but cargo doesn't watch the folder itself: without this, an
// added or deleted migration file isn't picked up until some Rust file changes (and the dev server's
// watcher would restart the old binary).
fn main() {
    println!("cargo:rerun-if-changed=../../migrations");
}
