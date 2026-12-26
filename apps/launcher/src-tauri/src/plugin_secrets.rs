//! Secret plugin settings (fields a plugin manifest marks `secret`) live in the Windows Credential Manager,
//! like model keys. Only a game launch receives them, and only for enabled plugins.
use serde_json::{Map, Value};
use std::path::Path;

const SERVICE: &str = "Perspectra";

fn valid_plugin(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && id.as_bytes()[0] != b'-'
}

fn valid_field(name: &str) -> bool {
    !name.is_empty() && name.len() <= 40 && name.as_bytes()[0].is_ascii_alphabetic()
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn entry(plugin: &str, field: &str) -> Result<keyring::Entry, String> {
    if !valid_plugin(plugin) || !valid_field(field) {
        return Err("插件密钥标识无效。".into());
    }
    keyring::Entry::new(SERVICE, &format!("plugin-config/{plugin}/{field}")).map_err(|_| "无法访问系统凭据管理器。".into())
}

pub fn get(plugin: &str, field: &str) -> Option<String> {
    entry(plugin, field).ok()?.get_password().ok()
}

/// An empty value clears the stored one.
pub fn set(plugin: &str, field: &str, value: &str) -> Result<(), String> {
    if value.len() > 8192 {
        return Err("插件密钥过长。".into());
    }
    let entry = entry(plugin, field)?;
    if value.is_empty() {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("无法清除已保存的插件密钥。".into()),
        };
    }
    entry.set_password(value).map_err(|_| "无法保存插件密钥到系统凭据管理器。".into())
}

/// `(plugin id, path, enabled, secret fields)` for each saved plugin, from a Launcher snapshot.
fn plugins(snapshot: &Value) -> Vec<(String, String, bool, Vec<String>)> {
    let Some(list) = snapshot["preferences"]["hostPlugins"].as_array() else { return vec![] };
    list.iter()
        .filter_map(|plugin| {
            let id = plugin["id"].as_str()?.to_string();
            let fields = snapshot["pluginManifests"][&id]["manifest"]["config"]
                .as_object()
                .map(|config| {
                    config.iter().filter(|(_, field)| field["secret"] == Value::Bool(true)).map(|(name, _)| name.clone()).collect()
                })
                .unwrap_or_default();
            Some((id, plugin["path"].as_str().unwrap_or_default().to_string(), plugin["enabled"] == Value::Bool(true), fields))
        })
        .collect()
}

/// Replaces any `pluginSecrets` the page sent; a launch gets the stored ones for enabled plugins.
pub fn inject(request: &mut Value, snapshot: Option<&Value>, lookup: impl Fn(&str, &str) -> Option<String>) {
    let Some(object) = request.as_object_mut() else { return };
    object.remove("pluginSecrets");
    let Some(snapshot) = snapshot else { return };
    let mut secrets = Map::new();
    for (id, _, enabled, fields) in plugins(snapshot) {
        if !enabled {
            continue;
        }
        let values: Map<String, Value> =
            fields.iter().filter_map(|field| lookup(&id, field).map(|value| (field.clone(), Value::String(value)))).collect();
        if !values.is_empty() {
            secrets.insert(id, Value::Object(values));
        }
    }
    if !secrets.is_empty() {
        object.insert("pluginSecrets".into(), Value::Object(secrets));
    }
}

/// Persist only the old installation identity and field names. A disconnected
/// caller must never replay a preferences write to learn its outcome.
type Binding = (String, String, Vec<String>);

fn bindings(snapshot: &Value) -> Vec<Binding> {
    plugins(snapshot)
        .into_iter()
        .filter(|(_, _, _, fields)| !fields.is_empty())
        .map(|(id, path, _, fields)| (id, path, fields))
        .collect()
}

fn retained(id: &str, path: &str, current: &Value) -> bool {
    current.as_array().is_some_and(|list| list.iter().any(|p| p["id"] == id && p["path"] == path))
}

fn stale(before: &[Binding], after: &Value) -> Vec<(String, String)> {
    before.iter()
        .filter(|(id, path, _)| !retained(id, path, &after["preferences"]["hostPlugins"]))
        .flat_map(|(id, _, fields)| fields.iter().map(move |field| (id.clone(), field.clone())))
        .collect()
}

const FIELDS: &str = "plugin-field-owners.json";
const PENDING: &str = "plugin-cleanup.pending.json";
const UNAVAILABLE: &str = "插件设置变更尚待核对，暂不能使用相关密钥。";

pub fn pending(root: &Path) -> Result<bool, String> {
    root.join(PENDING).try_exists().map_err(|_| UNAVAILABLE.into())
}

fn write_bindings(root: &Path, name: &str, entries: &[Binding]) -> Result<(), String> {
    let target = root.join(name);
    let tmp = root.join(format!("{name}-{}.tmp", std::process::id()));
    let mut file = std::fs::File::create_new(&tmp).map_err(|_| UNAVAILABLE)?;
    let written = serde_json::to_writer(&mut file, entries).is_ok() && file.sync_all().is_ok();
    drop(file);
    if !written || std::fs::rename(&tmp, target).is_err() {
        let _ = std::fs::remove_file(tmp);
        return Err(UNAVAILABLE.into());
    }
    Ok(())
}

fn recorded(root: &Path) -> Result<Vec<Binding>, String> {
    match std::fs::read(root.join(FIELDS)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE.into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(_) => Err(UNAVAILABLE.into()),
    }
}

fn include_slot(entries: &mut Vec<Binding>, plugin: &str, path: &str, name: &str) -> bool {
    if let Some((_, _, fields)) = entries.iter_mut().find(|(id, file, _)| id == plugin && file == path) {
        if fields.iter().any(|field| field == name) { return false; }
        fields.push(name.to_string());
    } else {
        entries.push((plugin.to_string(), path.to_string(), vec![name.to_string()]));
    }
    true
}

/// The old module may be gone by the time its installation is replaced.
/// Before storing a value, remember only the slot and its confirmed owner.
pub fn record_slot(root: &Path, snapshot: &Value, plugin: &str, name: &str) -> Result<(), String> {
    if !valid_plugin(plugin) || !valid_field(name) { return Err("插件密钥标识无效。".into()); }
    let (_, path, _, _) = plugins(snapshot).into_iter()
        .find(|(id, path, _, fields)| id == plugin && !path.is_empty() && fields.iter().any(|field| field == name))
        .ok_or("当前插件未声明此密钥字段，请刷新插件设置。")?;
    let mut known = recorded(root)?;
    if include_slot(&mut known, plugin, &path, name) {
        write_bindings(root, FIELDS, &known)?;
    }
    Ok(())
}

pub fn prepare(root: &Path, before: &Value, requested: &Value) -> Result<bool, String> {
    let mut known = bindings(before);
    for (id, path, fields) in recorded(root)? {
        if retained(&id, &path, &before["preferences"]["hostPlugins"]) {
            for field in fields { include_slot(&mut known, &id, &path, &field); }
        }
    }
    let old: Vec<_> = known.into_iter()
        .filter(|(id, path, _)| !retained(id, path, requested))
        .collect();
    if old.is_empty() { return Ok(false); }
    write_bindings(root, PENDING, &old)?;
    Ok(true)
}

/// Keep the journal across partial deletion, lookup failure, or a second crash.
/// Clearing a missing value is idempotent. An unchanged installation keeps it.
pub fn reconcile(
    root: &Path,
    snapshot: &Value,
    store: &impl Fn(&str, &str, &str) -> Result<(), String>,
) -> Result<(), String> {
    let Some(installed) = snapshot["preferences"]["hostPlugins"].as_array() else {
        return Err(UNAVAILABLE.into());
    };
    if installed.iter().any(|plugin| !plugin["id"].is_string() || !plugin["path"].is_string()) {
        return Err(UNAVAILABLE.into());
    }
    let path = root.join(PENDING);
    let old: Vec<Binding> = serde_json::from_slice(&std::fs::read(&path).map_err(|_| UNAVAILABLE)?)
        .map_err(|_| UNAVAILABLE)?;
    for (plugin, field) in stale(&old, snapshot) {
        store(&plugin, &field, "")?;
    }
    let mut known = recorded(root)?;
    let count = known.len();
    known.retain(|(id, file, _)| retained(id, file, &snapshot["preferences"]["hostPlugins"]));
    if known.len() != count {
        if known.is_empty() { std::fs::remove_file(root.join(FIELDS)).map_err(|_| UNAVAILABLE)?; }
        else { write_bindings(root, FIELDS, &known)?; }
    }
    std::fs::remove_file(path).map_err(|_| UNAVAILABLE.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot(plugins: Value) -> Value {
        json!({
            "preferences": { "hostPlugins": plugins },
            "pluginManifests": {
                "tts": { "manifest": { "config": {
                    "endpoint": { "type": "string", "title": "地址" },
                    "apiKey": { "type": "string", "title": "Key", "secret": true }
                } } },
                "plain": { "missing": true }
            }
        })
    }

    #[test]
    fn a_launch_gets_stored_secrets_for_enabled_plugins_only() {
        let snap = snapshot(json!([
            { "id": "tts", "path": "D:/p/tts.mjs", "enabled": true },
            { "id": "plain", "path": "D:/p/plain.mjs", "enabled": true }
        ]));
        let mut request = json!({ "operation": "start", "pluginSecrets": { "tts": { "apiKey": "from-page" } } });
        inject(&mut request, Some(&snap), |id, field| (id == "tts" && field == "apiKey").then(|| "stored".to_string()));
        assert_eq!(request["pluginSecrets"], json!({ "tts": { "apiKey": "stored" } }));

        let disabled = snapshot(json!([{ "id": "tts", "path": "D:/p/tts.mjs", "enabled": false }]));
        let mut request = json!({ "operation": "start" });
        inject(&mut request, Some(&disabled), |_, _| Some("stored".to_string()));
        assert!(request.get("pluginSecrets").is_none());
    }

    #[test]
    fn other_requests_never_carry_page_supplied_secrets() {
        let mut request = json!({ "operation": "preferences", "pluginSecrets": { "tts": { "apiKey": "x" } } });
        inject(&mut request, None, |_, _| Some("stored".to_string()));
        assert!(request.get("pluginSecrets").is_none());
    }

    #[test]
    fn secrets_are_dropped_when_a_plugin_is_removed_or_points_at_another_file() {
        let before = bindings(&snapshot(json!([{ "id": "tts", "path": "D:/p/tts.mjs", "enabled": true }])));
        let same = snapshot(json!([{ "id": "tts", "path": "D:/p/tts.mjs", "enabled": false }]));
        assert!(stale(&before, &same).is_empty());
        let moved = snapshot(json!([{ "id": "tts", "path": "D:/other/tts.mjs", "enabled": true }]));
        assert_eq!(stale(&before, &moved), vec![("tts".to_string(), "apiKey".to_string())]);
        let removed = snapshot(json!([]));
        assert_eq!(stale(&before, &removed), vec![("tts".to_string(), "apiKey".to_string())]);
    }

    #[test]
    fn identifiers_are_checked_before_touching_the_credential_store() {
        assert!(valid_plugin("tts") && valid_plugin("demo-bgm") && !valid_plugin("-x") && !valid_plugin("A") && !valid_plugin(""));
        assert!(valid_field("apiKey") && valid_field("api_key2") && !valid_field("1key") && !valid_field("a/b") && !valid_field(""));
        assert!(entry("../x", "apiKey").is_err());
    }
}
