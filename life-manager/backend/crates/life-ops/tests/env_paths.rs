//! `path_from_env`: relative paths from `.env` resolve against the folder holding `.env`, not the
//! working directory (`cargo run` runs in life-manager/backend, the paths are written for the repo root).
//!
//! One test in its own binary, because it changes the process-wide working directory and environment.

use std::path::PathBuf;

use hermes_life_ops::config::path_from_env;

#[test]
fn relative_env_paths_resolve_from_the_env_file_folder() {
    let root = std::env::temp_dir().join(format!("hermes-env-paths-{}", std::process::id()));
    let nested = root.join("life-manager").join("backend");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::write(root.join(".env"), "SECOND_BRAIN_DIR=data/second-brain\n").unwrap();
    let root = root.canonicalize().unwrap();
    std::env::set_current_dir(&nested).unwrap();

    // SAFETY: this binary runs this single test, so no other thread reads the environment meanwhile.
    unsafe {
        std::env::set_var("HERMES_TEST_REL_PATH", "data/second-brain");
        std::env::set_var("HERMES_TEST_ABS_PATH", "/srv/vault");
        std::env::set_var("HERMES_TEST_EMPTY_PATH", "  ");
        std::env::remove_var("HERMES_TEST_UNSET_PATH");
    }

    assert_eq!(
        path_from_env("HERMES_TEST_REL_PATH"),
        Some(root.join("data/second-brain")),
        "relative paths are taken from the folder of the nearest .env up from the working directory"
    );
    assert_eq!(path_from_env("HERMES_TEST_ABS_PATH"), Some(PathBuf::from("/srv/vault")));
    assert_eq!(path_from_env("HERMES_TEST_EMPTY_PATH"), None);
    assert_eq!(path_from_env("HERMES_TEST_UNSET_PATH"), None);

    // Without any .env up the tree, the working directory is the base (old behaviour).
    std::fs::remove_file(root.join(".env")).unwrap();
    assert_eq!(
        path_from_env("HERMES_TEST_REL_PATH"),
        Some(nested.canonicalize().unwrap().join("data/second-brain"))
    );

    std::env::set_current_dir(std::env::temp_dir()).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
}
