//! Checks tool arguments against the very JSON Schemas the tools publish, so
//! what clients are told and what is enforced can't drift apart. Covers the
//! keywords the catalogue uses; messages say what to change.

use serde_json::Value;

/// Some clients send every optional argument, as `null`: the same as leaving it
/// out.
pub fn drop_nulls(v: &mut Value) {
    match v {
        Value::Object(map) => {
            map.retain(|_, v| !v.is_null());
            map.values_mut().for_each(drop_nulls);
        }
        Value::Array(items) => items.iter_mut().for_each(drop_nulls),
        _ => {}
    }
}

fn at(path: &str) -> String {
    if path.is_empty() {
        "The arguments".into()
    } else {
        format!("`{path}`")
    }
}

/// `Err` with one readable problem, the first one found.
pub fn check(schema: &Value, v: &Value, path: &str) -> Result<(), String> {
    let kind = schema["type"].as_str().unwrap_or("");
    let fits = match kind {
        "object" => v.is_object(),
        "array" => v.is_array(),
        "string" => v.is_string(),
        "boolean" => v.is_boolean(),
        "integer" => v.is_i64() || v.is_u64(),
        "number" => v.is_number(),
        _ => true,
    };
    if !fits {
        let article = if matches!(kind, "object" | "array" | "integer") {
            "an"
        } else {
            "a"
        };
        return Err(format!("{} must be {article} {kind}.", at(path)));
    }
    if let Some(options) = schema["enum"].as_array() {
        if !options.contains(v) {
            let names: Vec<String> = options.iter().map(ToString::to_string).collect();
            return Err(format!("{} must be one of {}.", at(path), names.join(", ")));
        }
    }
    match v {
        Value::Object(map) => {
            let props = schema["properties"].as_object();
            for name in schema["required"].as_array().into_iter().flatten() {
                let name = name.as_str().unwrap_or("");
                if !map.contains_key(name) {
                    return Err(format!("`{}` is missing.", join(path, name)));
                }
            }
            for (name, value) in map {
                match props.and_then(|p| p.get(name)) {
                    Some(s) => check(s, value, &join(path, name))?,
                    None => {
                        let known: Vec<&str> = props
                            .into_iter()
                            .flat_map(|p| p.keys().map(String::as_str))
                            .collect();
                        return Err(format!(
                            "`{}` isn't an argument here. Known: {}.",
                            join(path, name),
                            known.join(", ")
                        ));
                    }
                }
            }
        }
        Value::Array(items) => {
            let n = items.len() as u64;
            if schema["minItems"].as_u64().is_some_and(|min| n < min) {
                return Err(format!("{} needs at least one entry.", at(path)));
            }
            if let Some(max) = schema["maxItems"].as_u64().filter(|max| n > *max) {
                return Err(format!(
                    "{} has {n} entries; at most {max} fit in one call. Send the rest in another call.",
                    at(path)
                ));
            }
            for (i, item) in items.iter().enumerate() {
                check(&schema["items"], item, &format!("{path}[{i}]"))?;
            }
        }
        Value::String(s) => {
            let n = s.chars().count() as u64;
            if schema["minLength"].as_u64().is_some_and(|min| n < min) || s.contains('\0') {
                return Err(format!("{} can't be empty.", at(path)));
            }
            if let Some(max) = schema["maxLength"].as_u64().filter(|max| n > *max) {
                return Err(format!(
                    "{} is {n} characters long; at most {max} are allowed.",
                    at(path)
                ));
            }
        }
        Value::Number(_) => {
            let n = v.as_f64().unwrap_or(0.0);
            let low = schema["minimum"].as_f64().filter(|m| n < *m);
            let high = schema["maximum"].as_f64().filter(|m| n > *m);
            if low.is_some() || high.is_some() {
                return Err(format!(
                    "{} must be between {} and {}.",
                    at(path),
                    schema["minimum"],
                    schema["maximum"]
                ));
            }
        }
        _ => {}
    }
    Ok(())
}

fn join(path: &str, name: &str) -> String {
    if path.is_empty() {
        name.into()
    } else {
        format!("{path}.{name}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn arguments_are_checked_against_the_published_schema() {
        let s = json!({ "type": "object", "required": ["title"], "properties": {
            "title": { "type": "string", "minLength": 1, "maxLength": 5 },
            "level": { "type": "string", "enum": ["low", "high"] },
            "n": { "type": "integer", "minimum": 1, "maximum": 9 },
            "tags": { "type": "array", "maxItems": 2, "minItems": 1, "items": { "type": "string" } },
        } });
        let bad = |v: Value| check(&s, &v, "").unwrap_err();
        assert!(check(
            &s,
            &json!({"title": "ok", "level": "low", "n": 3, "tags": ["a"]}),
            ""
        )
        .is_ok());
        assert_eq!(bad(json!({})), "`title` is missing.");
        assert_eq!(bad(json!([])), "The arguments must be an object.");
        assert!(bad(json!({"title": ""})).contains("can't be empty"));
        assert!(bad(json!({"title": "too long"})).contains("at most 5"));
        assert!(bad(json!({"title": 3})).contains("must be a string"));
        assert!(bad(json!({"title": "a", "level": "mid"})).contains("one of"));
        assert!(bad(json!({"title": "a", "n": 1.5})).contains("integer"));
        assert!(bad(json!({"title": "a", "n": 10})).contains("between 1 and 9"));
        assert!(bad(json!({"title": "a", "tags": []})).contains("at least one"));
        assert!(bad(json!({"title": "a", "tags": ["a", "b", "c"]})).contains("at most 2"));
        assert!(bad(json!({"title": "a", "tags": ["a", 2]})).contains("`tags[1]`"));
        assert!(bad(json!({"title": "a", "sql": "x"})).contains("`sql` isn't an argument"));
    }

    #[test]
    fn nulls_count_as_left_out() {
        let mut v = json!({"a": null, "b": [{"c": null, "d": 1}]});
        drop_nulls(&mut v);
        assert_eq!(v, json!({"b": [{"d": 1}]}));
    }
}
