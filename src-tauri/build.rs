fn main() {
    // Les assets du frontend (../src) sont embarqués à la compilation par
    // tauri-build. Déclarer explicitement le dossier évite de réutiliser un
    // asset obsolète lorsque seuls index.html ou les fichiers servis changent.
    println!("cargo:rerun-if-changed=../src");
    tauri_build::build()
}
