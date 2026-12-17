// Reads a Rocket League .replay file (with boxcars) and boils it down to what the
// Replay lab draws: the ball and every car, sampled RATE times a second, plus the
// clock, goals and scoreboard. The result is JSON (see `parse`), read by
// public/replay-lab.js.
//
// No wasm-bindgen: the page calls four plain functions.
//   alloc(len) -> ptr        room for the file
//   parse(ptr, len) -> 0|1   0 = read, 1 = couldn't (result_* then holds the reason)
//   result_ptr(), result_len()   the JSON (or the error text)
//
// Track layout: frame-major; each frame holds the ball, then each player in
// `players` order; each of those is 8 numbers: x, y, z (unreal units), the
// rotation as a quaternion qx, qy, qz, qw (× 4096, sign kept continuous so it
// interpolates and compresses well; the ball's is left at 0, 0, 0, 4096), boost (0–255, +256 while boosting).
// Missing = -32768.

use boxcars::{ActorId, Attribute, HeaderProp, ParserBuilder};
use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Write;

const RATE: f32 = 10.0;
const MISSING: i16 = i16::MIN;
const CH: usize = 8;

thread_local! {
    static RESULT: RefCell<Vec<u8>> = RefCell::new(Vec::new());
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    unsafe { drop(Vec::from_raw_parts(ptr, 0, len)) }
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}

#[no_mangle]
pub extern "C" fn parse(ptr: *const u8, len: usize) -> u32 {
    let data = unsafe { std::slice::from_raw_parts(ptr, len) };
    let (code, out) = match read(data) {
        Ok(json) => (0, json),
        Err(e) => (1, e),
    };
    RESULT.with(|r| *r.borrow_mut() = out.into_bytes());
    code
}

// ---------- header helpers ----------
fn prop<'a>(props: &'a [(String, HeaderProp)], key: &str) -> Option<&'a HeaderProp> {
    props.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}
fn prop_str(props: &[(String, HeaderProp)], key: &str) -> String {
    match prop(props, key) {
        Some(HeaderProp::Str(s)) | Some(HeaderProp::Name(s)) => s.clone(),
        Some(HeaderProp::Byte { value: Some(v), .. }) => v.clone(),
        _ => String::new(),
    }
}
fn prop_int(props: &[(String, HeaderProp)], key: &str) -> i64 {
    match prop(props, key) {
        Some(HeaderProp::Int(i)) => *i as i64,
        Some(HeaderProp::QWord(q)) => *q as i64,
        Some(HeaderProp::Float(f)) => *f as i64,
        _ => 0,
    }
}
fn prop_bool(props: &[(String, HeaderProp)], key: &str) -> bool {
    matches!(prop(props, key), Some(HeaderProp::Bool(true)))
}

fn json_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => { let _ = write!(out, "\\u{:04x}", c as u32); }
            c => out.push(c),
        }
    }
    out.push('"');
}

// A quaternion and its negative are the same rotation: keep the one nearest the
// last sample, so values change smoothly.
fn continuous(q: [f32; 4], last: &mut [f32; 4]) -> [f32; 4] {
    let len = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt().max(1e-6);
    let mut n = [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
    if n[0] * last[0] + n[1] * last[1] + n[2] * last[2] + n[3] * last[3] < 0.0 { n = [-n[0], -n[1], -n[2], -n[3]]; }
    *last = n;
    n
}

fn qq(v: f32) -> i16 {
    (v * 4096.0).round().clamp(-4096.0, 4096.0) as i16
}

fn q16(v: f32) -> i16 {
    v.round().clamp(-32767.0, 32767.0) as i16
}

// ---------- the network stream ----------
const ROT_SIGN: f32 = 1.0;

// A body's last update: where it was, how fast it was going (unreal units/s) and
// when. Updates arrive every 0.03–0.1 s at uneven times, so each sample is moved
// on by its velocity to the exact sample moment; without that, motion stutters.
#[derive(Default, Clone)]
struct Body { x: f32, y: f32, z: f32, q: [f32; 4], known: bool, v: [f32; 3], w: [f32; 3], t: f32 }

impl Body {
    fn at(&self, t: f32) -> (f32, f32, f32) {
        let dt = (t - self.t).clamp(-0.1, 0.15);
        (self.x + self.v[0] * dt, self.y + self.v[1] * dt, (self.z + self.v[2] * dt).max(0.0))
    }
    // The rotation at time t: turned on by the replicated angular velocity
    // (radians/s × 100, world axes) for the time since the update.
    fn rot_at(&self, t: f32) -> [f32; 4] {
        let dt = (t - self.t).clamp(-0.1, 0.15) * ROT_SIGN;
        let (wx, wy, wz) = (self.w[0] / 100.0, self.w[1] / 100.0, self.w[2] / 100.0);
        let sp = (wx * wx + wy * wy + wz * wz).sqrt();
        if sp < 1e-4 { return self.q; }
        let half = sp * dt / 2.0;
        let k = half.sin() / sp;
        let d = [wx * k, wy * k, wz * k, half.cos()];
        let q = self.q;
        // d ⊗ q
        let r = [
            d[3] * q[0] + d[0] * q[3] + d[1] * q[2] - d[2] * q[1],
            d[3] * q[1] - d[0] * q[2] + d[1] * q[3] + d[2] * q[0],
            d[3] * q[2] + d[0] * q[1] - d[1] * q[0] + d[2] * q[3],
            d[3] * q[3] - d[0] * q[0] - d[1] * q[1] - d[2] * q[2],
        ];
        let l = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2] + r[3] * r[3]).sqrt().max(1e-6);
        [r[0] / l, r[1] / l, r[2] / l, r[3] / l]
    }
}

struct Player { name: String, team: i32, samples: Vec<[i16; CH]>, seen: bool, last_q: [f32; 4] }

fn read(data: &[u8]) -> Result<String, String> {
    let replay = ParserBuilder::new(data)
        .must_parse_network_data()
        .parse()
        .map_err(|e| format!("{}", e))?;
    let frames = match &replay.network_frames {
        Some(nf) if !nf.frames.is_empty() => &nf.frames,
        _ => return Err("This replay has no game data in it.".into()),
    };
    let objects = &replay.objects;
    let obj = |id: i32| -> &str { objects.get(id as usize).map(|s| s.as_str()).unwrap_or("") };

    // Which kind each actor is.
    let mut ball_actor: Option<ActorId> = None;
    let mut ball = Body::default();
    let mut cars: HashMap<ActorId, Body> = HashMap::new();
    let mut car_pri: HashMap<ActorId, ActorId> = HashMap::new();
    let mut boost_car: HashMap<ActorId, ActorId> = HashMap::new(); // boost component → car
    let mut car_boost: HashMap<ActorId, (u8, bool)> = HashMap::new(); // car → (amount, boosting)
    let mut boost_comps: HashMap<ActorId, ()> = HashMap::new();
    let mut team_actor: HashMap<ActorId, i32> = HashMap::new();
    let mut pri_team: HashMap<ActorId, ActorId> = HashMap::new();
    let mut pri_player: HashMap<ActorId, usize> = HashMap::new();
    let mut players: Vec<Player> = Vec::new();
    let mut game_event: Option<ActorId> = None;
    let mut seconds_left: i32 = 300;
    let mut overtime_since: Option<f32> = None;

    let t0 = frames[0].time;
    let mut ball_samples: Vec<[i16; CH]> = Vec::new();
    let mut clock: Vec<i16> = Vec::new();
    let mut next_t = 0.0f32;

    for frame in frames.iter() {
        for id in &frame.deleted_actors {
            if ball_actor == Some(*id) { ball_actor = None; ball.known = false; }
            cars.remove(id);
            car_pri.remove(id);
            car_boost.remove(id);
            boost_car.remove(id);
            boost_comps.remove(id);
        }
        for na in &frame.new_actors {
            let name = obj(na.object_id.0);
            let loc = na.initial_trajectory.location.map(|l| (l.x as f32, l.y as f32, l.z as f32));
            if name.starts_with("Archetypes.Ball.") {
                ball_actor = Some(na.actor_id);
                ball = Body::default();
                if let Some((x, y, z)) = loc { ball = Body { x, y, z, q: [0.0, 0.0, 0.0, 1.0], known: true, v: [0.0; 3], w: [0.0; 3], t: frame.time }; }
            } else if name.starts_with("Archetypes.Car.Car_Default") {
                let mut b = Body::default();
                if let Some((x, y, z)) = loc { b = Body { x, y, z, q: [0.0, 0.0, 0.0, 1.0], known: true, v: [0.0; 3], w: [0.0; 3], t: frame.time }; }
                cars.insert(na.actor_id, b);
            } else if name.starts_with("Archetypes.CarComponents.CarComponent_Boost") {
                boost_comps.insert(na.actor_id, ());
            } else if name == "Archetypes.Teams.Team0" {
                team_actor.insert(na.actor_id, 0);
            } else if name == "Archetypes.Teams.Team1" {
                team_actor.insert(na.actor_id, 1);
            } else if name.starts_with("Archetypes.GameEvent.GameEvent_Soccar") || name.starts_with("Archetypes.GameEvent.GameEvent_Season") {
                game_event = Some(na.actor_id);
            }
        }
        for u in &frame.updated_actors {
            let key = obj(u.object_id.0);
            match (&u.attribute, key) {
                (Attribute::RigidBody(rb), "TAGame.RBActor_TA:ReplicatedRBState") => {
                    let q = &rb.rotation;
                    let v = if rb.sleeping { [0.0; 3] } else { rb.linear_velocity.map_or([0.0; 3], |v| [v.x, v.y, v.z]) };
                    let w = if rb.sleeping { [0.0; 3] } else { rb.angular_velocity.map_or([0.0; 3], |w| [w.x, w.y, w.z]) };
                    let body = Body { x: rb.location.x, y: rb.location.y, z: rb.location.z, q: [q.x, q.y, q.z, q.w], known: true, v, w, t: frame.time };
                    if ball_actor == Some(u.actor_id) { ball = body; } else if let Some(c) = cars.get_mut(&u.actor_id) { *c = body; }
                }
                (Attribute::ActiveActor(a), "Engine.Pawn:PlayerReplicationInfo") => {
                    if cars.contains_key(&u.actor_id) && a.active { car_pri.insert(u.actor_id, a.actor); }
                }
                (Attribute::ActiveActor(a), "TAGame.CarComponent_TA:Vehicle") => {
                    if boost_comps.contains_key(&u.actor_id) && a.active { boost_car.insert(u.actor_id, a.actor); }
                }
                (Attribute::ReplicatedBoost(b), _) => {
                    if let Some(car) = boost_car.get(&u.actor_id) {
                        let e = car_boost.entry(*car).or_insert((85, false));
                        e.0 = b.boost_amount;
                    }
                }
                (Attribute::Byte(v), "TAGame.CarComponent_Boost_TA:ReplicatedBoostAmount") => {
                    if let Some(car) = boost_car.get(&u.actor_id) {
                        car_boost.entry(*car).or_insert((85, false)).0 = *v;
                    }
                }
                (Attribute::Byte(v), "TAGame.CarComponent_TA:ReplicatedActive") => {
                    if let Some(car) = boost_car.get(&u.actor_id) {
                        car_boost.entry(*car).or_insert((85, false)).1 = v % 2 == 1;
                    }
                }
                (Attribute::ActiveActor(a), "Engine.PlayerReplicationInfo:Team") => {
                    pri_team.insert(u.actor_id, a.actor);
                    if let (Some(&i), Some(&t)) = (pri_player.get(&u.actor_id), team_actor.get(&a.actor)) { players[i].team = t; }
                }
                (Attribute::String(name), "Engine.PlayerReplicationInfo:PlayerName") => {
                    let team = pri_team.get(&u.actor_id).and_then(|t| team_actor.get(t)).copied().unwrap_or(-1);
                    let i = match players.iter().position(|p| &p.name == name) {
                        Some(i) => i,
                        None => { players.push(Player { name: name.clone(), team, samples: Vec::new(), seen: false, last_q: [0.0, 0.0, 0.0, 1.0] }); players.len() - 1 }
                    };
                    if team >= 0 { players[i].team = team; }
                    pri_player.insert(u.actor_id, i);
                }
                (Attribute::Int(s), "TAGame.GameEvent_Soccar_TA:SecondsRemaining") => {
                    if game_event.map_or(true, |g| g == u.actor_id) { seconds_left = *s; }
                }
                (Attribute::Boolean(true), "TAGame.GameEvent_Soccar_TA:bOverTime") => {
                    if overtime_since.is_none() { overtime_since = Some(frame.time); }
                }
                _ => {}
            }
        }

        // Take samples up to this frame's time.
        while next_t <= frame.time - t0 {
            let n = ball_samples.len();
            let at_t = t0 + next_t;
            ball_samples.push(if ball.known {
                let (x, y, z) = ball.at(at_t);
                [q16(x), q16(y), q16(z), 0, 0, 0, 4096, 0]
            } else { [MISSING; CH] });
            for p in players.iter_mut() { p.samples.resize(n + 1, [MISSING; CH]); }
            for (car, b) in cars.iter() {
                if !b.known { continue; }
                let Some(pri) = car_pri.get(car) else { continue };
                let Some(&i) = pri_player.get(pri) else { continue };
                let (amount, on) = car_boost.get(car).copied().unwrap_or((85, false));
                let q = continuous(b.rot_at(at_t), &mut players[i].last_q);
                let (x, y, z) = b.at(at_t);
                players[i].samples[n] = [q16(x), q16(y), q16(z), qq(q[0]), qq(q[1]), qq(q[2]), qq(q[3]), amount as i16 + if on { 256 } else { 0 }];
                players[i].seen = true;
            }
            clock.push(match overtime_since {
                Some(s) => 10000 + (frame.time - s).max(0.0) as i16,
                None => seconds_left.clamp(0, 9999) as i16,
            });
            next_t = ball_samples.len() as f32 / RATE;
        }
    }

    // Players who never had a car (spectators) are left out.
    let kept: Vec<&Player> = players.iter().filter(|p| p.seen).collect();
    let n = ball_samples.len();
    let props = &replay.properties;

    let mut out = String::with_capacity(n * (kept.len() + 1) * CH * 6 + 4096);
    out.push('{');
    let _ = write!(out, "\"reader\":\"boxcars\",\"channels\":8,\"netVersion\":{},\"rate\":{},\"frames\":{},\"duration\":{:.2},", replay.net_version.unwrap_or(0), RATE, n, n as f32 / RATE);
    out.push_str("\"meta\":{\"title\":"); json_str(&mut out, &prop_str(props, "ReplayName"));
    out.push_str(",\"map\":"); json_str(&mut out, &prop_str(props, "MapName"));
    out.push_str(",\"date\":"); json_str(&mut out, &prop_str(props, "Date"));
    out.push_str(",\"matchType\":"); json_str(&mut out, &prop_str(props, "MatchType"));
    out.push_str(",\"recordedBy\":"); json_str(&mut out, &prop_str(props, "PlayerName"));
    let _ = write!(out, ",\"teamSize\":{},\"score\":[{},{}]}}", prop_int(props, "TeamSize"), prop_int(props, "Team0Score"), prop_int(props, "Team1Score"));

    // Scoreboard: the header's PlayerStats, matched to the players by name.
    let stats: Vec<&Vec<(String, HeaderProp)>> = match prop(props, "PlayerStats") { Some(HeaderProp::Array(a)) => a.iter().collect(), _ => Vec::new() };
    out.push_str(",\"players\":[");
    for (i, p) in kept.iter().enumerate() {
        if i > 0 { out.push(','); }
        let s = stats.iter().find(|s| prop_str(s, "Name") == p.name);
        out.push_str("{\"name\":"); json_str(&mut out, &p.name);
        let team = if p.team >= 0 { p.team as i64 } else { s.map_or(0, |s| prop_int(s, "Team")) };
        let _ = write!(out, ",\"team\":{}", team);
        if let Some(s) = s {
            out.push_str(",\"platform\":"); json_str(&mut out, &prop_str(s, "Platform").replace("OnlinePlatform_", ""));
            let _ = write!(out, ",\"score\":{},\"goals\":{},\"assists\":{},\"saves\":{},\"shots\":{},\"bot\":{}",
                prop_int(s, "Score"), prop_int(s, "Goals"), prop_int(s, "Assists"), prop_int(s, "Saves"), prop_int(s, "Shots"), prop_bool(s, "bBot"));
        }
        out.push('}');
    }
    out.push(']');

    // Goals: the header says which network frame each one happened on.
    out.push_str(",\"goals\":[");
    if let Some(HeaderProp::Array(goals)) = prop(props, "Goals") {
        for (i, g) in goals.iter().enumerate() {
            if i > 0 { out.push(','); }
            let f = prop_int(g, "frame").max(0) as usize;
            let t = frames.get(f.min(frames.len() - 1)).map_or(0.0, |fr| fr.time - t0);
            let _ = write!(out, "{{\"t\":{:.2},\"team\":{},\"player\":", t, prop_int(g, "PlayerTeam"));
            json_str(&mut out, &prop_str(g, "PlayerName"));
            out.push('}');
        }
    }
    out.push(']');

    out.push_str(",\"clock\":[");
    for (i, c) in clock.iter().enumerate() { if i > 0 { out.push(','); } let _ = write!(out, "{}", c); }
    out.push_str("],\"track\":[");
    let mut first = true;
    for f in 0..n {
        let rows = std::iter::once(&ball_samples[f]).chain(kept.iter().map(|p| &p.samples[f]));
        for row in rows {
            for v in row.iter() {
                if !first { out.push(','); }
                first = false;
                let _ = write!(out, "{}", v);
            }
        }
    }
    out.push_str("]}");
    Ok(out)
}
