extends Node
## Native Carrier v1. All methods and signals run on the owning SceneTree thread.
## The game renders PlayerView and supplies any local capability handlers.
signal session_ready
signal disconnected
signal view_changed(view: Dictionary, keys: Array)
signal presentation_changed(entities: Array)
var _presentation_enabled := false
var _presentation_ready := false
var _presentation: Array = []
var has_presentation := false
var _archetypes: Array = []

func enable_presentation(archetypes: Array) -> bool:
	if archetypes.size() > 16:
		return false
	var valid = RegEx.create_from_string("^[a-z][a-z0-9.-]{0,39}$")
	var accepted: Array = []
	for id in archetypes:
		if not id is String or id in accepted or valid.search(id) == null:
			return false
		accepted.append(id)
	_archetypes = accepted
	_presentation_enabled = true
	if online:
		_subscribe_presentation()
	return true

func current_presentation() -> Array:
	return _presentation.duplicate(true)

func _subscribe_presentation() -> void:
	send_frame({"type":"presentation.subscribe","version":1,"archetypes":_archetypes})

func _clear_presentation() -> void:
	has_presentation = false
	if not _presentation.is_empty():
		_presentation.clear()
		presentation_changed.emit([])

func _receive_presentation(frame: Dictionary) -> void:
	if not _presentation_ready or _resync or _view.is_empty() or frame.get("version") != 1 or frame.get("viewEpoch") != _view_epoch or frame.get("viewVersion") != view_version:
		return
	var entities = frame.get("entities")
	if not entities is Array or entities.size() > 32:
		return
	var visible = _view.get("scene")
	var rows: Array = []
	var pattern = RegEx.create_from_string("^[a-z][a-z0-9.-]{0,39}$")
	for item in entities:
		if not visible is Dictionary or not item is Dictionary or not key(item.get("entityId")) or not item.get("visualArchetypeId") is String:
			continue
		var id: String = item["entityId"]
		var kind = item.get("kind")
		var archetype: String = item["visualArchetypeId"]
		if pattern.search(archetype) == null:
			continue
		if (kind == "location" and id == visible.get("locationId")) or (kind == "character" and visible.get("recipients",[]).any(func(person): return person.get("id") == id)):
			rows.append({"entityId":id,"kind":kind,"visualArchetypeId":archetype,"fallback":archetype not in _archetypes})
	has_presentation = true
	if rows != _presentation:
		_presentation = rows
		presentation_changed.emit(current_presentation())
signal input_changed(frame: Dictionary)
signal device_event(event: String, value: Dictionary)

const MESSAGE_LIMIT := 256 * 1024
const HISTORY_LIMIT := 256
const Device = preload("carrier_device.gd")
var device = Device.new(self)
var client_name := "godot-carrier"
var client_version := "0.1.0"
var online := false
var view_version := 0
var last_frame_bytes := 0
var connection_epoch := ""
var generation := 0
var permissions: Array = []

var _grant: Dictionary = {}
var _peer: WebSocketPeer
var _hello_sent := false
var _hello_deadline := 0
var _view: Dictionary = {}
var _view_epoch := ""
var _resync := false
var _inputs: Dictionary = {}
var _retired: Dictionary = {}

static func serial() -> String:
	return Crypto.new().generate_random_bytes(12).hex_encode()

static func key(value: Variant) -> bool:
	return value is String and not value.strip_edges().is_empty() and value.length() <= 256 and not value.contains("\n") and not value.contains("\r")

static func wire_id(value: Variant) -> bool:
	return value is String and RegEx.create_from_string("^[A-Za-z0-9:-]{1,60}$").search(value) != null

func current_view() -> Dictionary:
	return _view.duplicate(true)

func activity_id() -> String:
	var active = _view.get("activity")
	if not _resync and active is Dictionary and active.get("active") == true and key(active.get("id")):
		return active["id"]
	return ""

func connect_grant(grant: Dictionary) -> bool:
	if OS.has_feature("web"):
		return false
	var url = grant.get("url")
	var token = grant.get("token")
	if not url is String or url.strip_edges() != url or RegEx.create_from_string("^ws://127\\.0\\.0\\.1:[0-9]{1,5}/carrier/v1$").search(url) == null:
		return false
	var port = int(url.get_slice(":", 2).get_slice("/", 0))
	if port < 1 or port > 65535 or not token is String or token.length() != 64 or RegEx.create_from_string("^[0-9a-f]{64}$").search(token) == null:
		return false
	for field in ["instanceId", "worldId", "branchId", "playerId"]:
		if not key(grant.get(field)):
			return false
	disconnect_peer()
	if _grant != grant:
		for input_id in _inputs.keys():
			_retired[input_id] = true
			if not _is_final(_inputs[input_id].get("result")):
				input_changed.emit(_unknown(input_id))
		_inputs.clear()
	_grant = grant.duplicate(true)
	generation += 1
	_peer = WebSocketPeer.new()
	# Godot defaults to 65,535 byte buffers. Keep room for legal 256 KiB frames
	# plus transport overhead; still reject any application message > MESSAGE_LIMIT.
	_peer.inbound_buffer_size = MESSAGE_LIMIT * 2
	_peer.outbound_buffer_size = MESSAGE_LIMIT * 2
	_peer.max_queued_packets = 32
	_peer.handshake_headers = PackedStringArray([
		"Authorization: Bearer " + token, "X-Perspectra-Instance: " + grant["instanceId"],
	])
	_hello_deadline = Time.get_ticks_msec() + 5000
	if _peer.connect_to_url(url) != OK:
		disconnect_peer()
		return false
	return true

func reconnect() -> bool:
	return not _grant.is_empty() and connect_grant(_grant)

func disconnect_peer() -> void:
	generation += 1
	var had_peer := _peer != null
	if _peer != null:
		_peer.close()
		_peer.poll()
	_peer = null
	online = false
	connection_epoch = ""
	permissions.clear()
	_presentation_ready = false
	_clear_presentation()
	_hello_sent = false
	_view.clear()
	_view_epoch = ""
	view_version = 0
	_resync = false
	device.clear_connection()
	if had_peer:
		view_changed.emit({}, [])
		disconnected.emit()

func _exit_tree() -> void:
	disconnect_peer()

func send_frame(frame: Dictionary) -> bool:
	if _peer == null or _peer.get_ready_state() != WebSocketPeer.STATE_OPEN:
		return false
	var payload := JSON.stringify(frame)
	if payload.to_utf8_buffer().size() > MESSAGE_LIMIT:
		return false
	return _peer.send_text(payload) == OK

func _process(_delta: float) -> void:
	if _peer == null:
		return
	var owned := _peer
	owned.poll()
	if owned.get_ready_state() == WebSocketPeer.STATE_CLOSED or (not online and Time.get_ticks_msec() >= _hello_deadline):
		disconnect_peer()
		return
	if owned.get_ready_state() != WebSocketPeer.STATE_OPEN:
		return
	if not _hello_sent:
		_hello_sent = send_frame({
			"type": "session.hello", "protocolVersion": 1, "instanceId": _grant["instanceId"],
			"worldId": _grant["worldId"], "branchId": _grant["branchId"], "playerId": _grant["playerId"],
			"capabilities": device.advertised.keys(), "client": {"name": client_name, "version": client_version},
		})
		if not _hello_sent:
			disconnect_peer()
			return
	while _peer == owned and owned.get_available_packet_count() > 0:
		var bytes = owned.get_packet()
		if not owned.was_string_packet() or bytes.size() > MESSAGE_LIMIT:
			disconnect_peer()
			return
		last_frame_bytes = bytes.size()
		var frame = JSON.parse_string(bytes.get_string_from_utf8())
		if not frame is Dictionary:
			disconnect_peer()
			return
		_receive(frame)
	if _peer == owned and online:
		_pump_input_recovery()
		device.pump()

func _receive(frame: Dictionary) -> void:
	var kind = frame.get("type")
	if not online:
		if (kind != "session.ready" or frame.get("protocolVersion") != 1 or
			not frame.get("permissions") is Array or not key(frame.get("connectionEpoch"))):
			disconnect_peer()
			return
		for field in ["instanceId", "worldId", "branchId", "playerId"]:
			if frame.get(field) != _grant.get(field):
				disconnect_peer()
				return
		online = true
		connection_epoch = frame["connectionEpoch"]
		permissions.assign(frame["permissions"])
		device.bind(frame.get("capabilities", []))
		for entry in _inputs.values():
			if not _is_final(entry.get("result")):
				entry["recovery"] = 0
				entry["next_query"] = Time.get_ticks_msec()
		if _presentation_enabled and permissions.has("view"):
			_subscribe_presentation()
		session_ready.emit()
		return
	match kind:
		"view.snapshot", "view.patch":
			_reduce_view(frame)
		"presentation.ready":
			_presentation_ready = _presentation_enabled and frame.get("version") == 1
		"presentation.unavailable":
			_presentation_ready = false
			_clear_presentation()
		"presentation.snapshot":
			_receive_presentation(frame)
		"player.ack", "player.result", "player.status":
			var input_id = frame.get("inputId")
			if _inputs.has(input_id):
				var entry = _inputs[input_id]
				if kind != "player.ack" and (not _is_final(entry.get("result")) or _is_final(frame)):
					entry["result"] = frame.duplicate(true)
				input_changed.emit(frame.duplicate(true))
		_:
			device.receive(frame)

func _reduce_view(frame: Dictionary) -> void:
	if not permissions.has("view"):
		return
	var epoch = frame.get("viewEpoch")
	var before = activity_id()
	if frame.get("type") == "view.snapshot":
		if not key(epoch) or frame.get("version") != 1 or not frame.get("view") is Dictionary:
			disconnect_peer()
			return
		if not _view_epoch.is_empty() and epoch != _view_epoch:
			device.clear_menus()
		_clear_presentation()
		_view = frame["view"].duplicate(true)
		_view_epoch = epoch
		view_version = 1
		_resync = false
		if before != activity_id():
			device.clear_menus()
		view_changed.emit(current_view(), _view.keys())
		return
	if _resync:
		return
	var patch = frame.get("patch")
	if (_view.is_empty() or epoch != _view_epoch or frame.get("fromVersion") != view_version or
		frame.get("toVersion") != view_version + 1 or not patch is Dictionary):
		request_view_resync()
		return
	if patch.has("historyAppend") and (not patch["historyAppend"] is Array or not _view.get("history") is Array or patch.has("history")):
		request_view_resync()
		return
	if patch.has("scene"):
		_clear_presentation()
	for field in patch.keys():
		if field == "historyAppend":
			_view["history"].append_array(patch[field].duplicate(true))
			if _view["history"].size() > HISTORY_LIMIT:
				_view["history"] = _view["history"].slice(-HISTORY_LIMIT)
		elif patch[field] == null:
			_view.erase(field)
		else:
			var value = patch[field]
			_view[field] = value.duplicate(true) if value is Dictionary or value is Array else value
	view_version += 1
	if before != activity_id():
		device.clear_menus()
	view_changed.emit(current_view(), patch.keys())

func request_view_resync() -> bool:
	if not online or _resync or not permissions.has("view"):
		return false
	_resync = true
	_clear_presentation()
	_view.clear()
	device.clear_menus()
	view_changed.emit({}, [])
	if send_frame({"type": "view.resync"}):
		return true
	disconnect_peer()
	return false

func _unknown(input_id: String) -> Dictionary:
	return {"inputId": input_id, "state": "unknown", "committed": false}

func _is_final(result: Variant) -> bool:
	# The Host can expose committed=true while deliveries/response are still pending.
	return result is Dictionary and ["complete","failed"].has(result.get("state"))

func input_result(input_id: String) -> Dictionary:
	if _inputs.has(input_id):
		return _inputs[input_id].get("result", {}).duplicate(true)
	return _unknown(input_id) if _retired.has(input_id) else {}

func speak(text: String, options: Dictionary = {}, input_id: String = "") -> String:
	var payload := options.duplicate(true)
	payload["text"] = text
	return submit_input("speak", payload, input_id)

func perform(option_id: String, options: Dictionary = {}, input_id: String = "") -> String:
	var payload := options.duplicate(true)
	payload["optionId"] = option_id
	return submit_input("perform", payload, input_id)

func submit_input(kind: String, payload: Dictionary, input_id: String = "") -> String:
	var chosen := serial() if input_id.is_empty() else input_id
	if not online or not permissions.has("player-input") or not wire_id(chosen) or _retired.has(chosen) or not ["speak", "perform"].has(kind):
		return ""
	if _inputs.has(chosen):
		var prior = _inputs[chosen]
		if prior["kind"] == kind and prior["payload"] == payload and query_input(chosen):
			return chosen
		return ""
	if _inputs.size() >= 512 or not send_frame({"type": "player.input", "id": serial(), "inputId": chosen, "kind": kind, "payload": payload}):
		return ""
	_inputs[chosen] = {"kind": kind, "payload": payload.duplicate(true)}
	return chosen

func _pump_input_recovery() -> void:
	var now := Time.get_ticks_msec()
	for input_id in _inputs.keys():
		var entry = _inputs[input_id]
		var attempt = entry.get("recovery", 6)
		if attempt < 6 and not _is_final(entry.get("result")) and entry.get("next_query", 0) <= now:
			if query_input(input_id):
				entry["next_query"] = now + (250 << attempt)
				entry["recovery"] = attempt + 1

func query_input(input_id: String) -> bool:
	return online and permissions.has("player-input") and wire_id(input_id) and not _retired.has(input_id) and _inputs.has(input_id) and send_frame({
		"type": "player.query", "id": serial(), "inputId": input_id,
	})
