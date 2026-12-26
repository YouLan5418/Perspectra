extends RefCounted
## One Carrier connection can declare multiple independently scoped providers.
## Business effects must be synchronous; null after an attempt means outcome unknown.

var client: Node
var advertised: Dictionary = {}
var _bindings: Dictionary = {}
var _ledgers: Dictionary = {}
var _menus: Dictionary = {}
var _menu_requests: Dictionary = {}
var _observation_requests: Dictionary = {}
var _menu_epoch := 0

func _init(owner: Node) -> void:
	client = owner

func advertise(capability_id: String, version: String) -> bool:
	if client.online or not client.key(capability_id) or not client.key(version) or capability_id.contains("@") or version.contains("@"):
		return false
	var identity := capability_id + "@" + version
	if not advertised.has(identity):
		advertised[identity] = {}
	return true

func register_handler(capability_id: String, version: String, method: String, queued: bool, handler: Callable) -> bool:
	if not client.key(method) or not handler.is_valid() or not advertise(capability_id, version):
		return false
	var handlers = advertised[capability_id + "@" + version]
	if handlers.has(method):
		return false
	handlers[method] = {"queued": queued, "effect": handler}
	return true

func clear_menus() -> void:
	# Keep the same mount's revision high-water marks through a view resync.
	_menu_epoch += 1
	if _bindings.is_empty():
		_menus.clear()
	_menu_requests.clear()

func clear_connection() -> void:
	_bindings.clear()
	_observation_requests.clear()
	clear_menus()

func bind(rows: Array) -> void:
	for row in rows:
		if not row is Dictionary or row.get("registered") != true or row.get("online") != true or not client.key(row.get("deviceScope")):
			continue
		var identity = row.get("id", "") + "@" + row.get("version", "")
		if not advertised.has(identity):
			continue
		var index := JSON.stringify([identity, row["deviceScope"]])
		if not _ledgers.has(index):
			if _ledgers.size() >= 16:
				continue
			_ledgers[index] = {}
		_bindings[identity] = {"id": row["id"], "version": row["version"], "scope": row["deviceScope"],
			"contextGeneration": row.get("contextGeneration"), "jobs": _ledgers[index]}
		for job in _ledgers[index].values():
			job["check"] = ""
			job["ack"] = ""
			job["checks"] = 0
			job["receipts"] = 0
			job["next_check"] = 0
			job["next_receipt"] = 0

func device_scope(id: String, version: String) -> String:
	return _bindings.get(id + "@" + version, {}).get("scope", "")

func counts(id: String, version: String) -> Dictionary:
	var identity := id + "@" + version
	var jobs = _bindings.get(identity, {}).get("jobs", {})
	if not _bindings.has(identity):
		var matching := _ledgers.keys().filter(func(index): return JSON.parse_string(index)[0] == identity)
		if matching.size() == 1:
			jobs = _ledgers[matching[0]]
	return {"reservations": jobs.size(), "queueDenied": jobs.values().filter(func(x):return x.get("denied", false)).size(),
		"receiptAcks": jobs.values().filter(func(x):return x.get("delivered", false)).size()}

func _frame(binding: Dictionary, kind: String, request: String) -> Dictionary:
	return {"type": kind, "id": request, "capabilityId": binding["id"], "version": binding["version"], "deviceScope": binding["scope"]}

func publish_menu(id: String, version: String, slot: String, actor: String, value: Dictionary, revision: int = -1) -> String:
	var identity := id + "@" + version
	var binding = _bindings.get(identity, {})
	var with_view = client.permissions.has("view")
	var activity = client.activity_id() if with_view else ""
	if (not client.permissions.has("capability-context") or not client.key(binding.get("contextGeneration"))
		or (with_view and activity.is_empty()) or not client.key(slot)):
		return ""
	if (not actor.is_empty() and not client.key(actor)) or JSON.stringify(value).to_utf8_buffer().size() > 16 * 1024:
		return ""
	var index := JSON.stringify([identity, slot, actor])
	var minimum = _menus.get(index, {}).get("revision", 0) + 1
	var next = minimum if revision == -1 else revision
	var request = client.serial()
	if next < minimum or next > 9007199254740991:
		client.device_event.emit("menu", {"id": request,"admission": "stale", "local": true})
		return request
	if (_menus.size() >= 128 and not _menus.has(index)) or _menu_requests.size() >= 128:
		return ""
	var frame = _frame(binding, "capability.context", request)
	frame.merge({"key": slot,"revision": next,"value": value,"contextGeneration": binding["contextGeneration"]})
	if with_view:
		frame["expectedActivityId"] = activity
	if not actor.is_empty():
		frame["characterId"] = actor
	if not client.send_frame(frame):
		return ""
	_menu_requests[request] = binding["scope"]
	_menus[index] = {"activity": activity,"revision": next,"epoch": _menu_epoch,
		"scope": binding["scope"],"generation": binding["contextGeneration"]}
	return request

func submit_observation(id: String, version: String, observation: Dictionary) -> String:
	var binding = _bindings.get(id + "@" + version, {})
	if not client.permissions.has("capabilities") or binding.is_empty() or _observation_requests.size() >= 128:
		return ""
	var request = client.serial()
	var frame := _frame(binding, "world.observe", request)
	frame["observation"] = observation
	if not client.send_frame(frame):
		return ""
	_observation_requests[request] = binding["scope"]
	return request

func _context_deadline(expected: Variant) -> int:
	var deadline := 9223372036854775807
	if expected == null:
		return deadline
	if not expected is Array or expected.size() > 16:
		return 0
	var now := Time.get_ticks_msec()
	for row in expected:
		if not row is Dictionary:
			return 0
		var value = row.get("validForMs")
		if not (value is float or value is int) or value < 1 or value > 60000 or int(value) != value:
			return 0
		deadline = mini(deadline, now + int(value))
	return deadline

func _matches(job: Dictionary) -> bool:
	var expected = job.get("expectedContext")
	if expected == null or expected.is_empty():
		return true
	if client.activity_id() != job["activityId"]:
		return false
	var identity = job["capabilityId"] + "@" + job["version"]
	for row in expected:
		if not row is Dictionary or row.get("activityId") != job["activityId"] or not client.key(row.get("key")):
			return false
		var key := JSON.stringify([identity, row["key"], row.get("characterId", "")])
		var menu = _menus.get(key, {})
		if (menu.get("revision") != row.get("revision") or menu.get("activity") != job["activityId"]
			or menu.get("epoch") != _menu_epoch or menu.get("generation") != row.get("contextGeneration")):
			return false
	return true

func receive(frame: Dictionary) -> void:
	var identity = str(frame.get("capabilityId", "")) + "@" + str(frame.get("version", ""))
	var binding: Dictionary = _bindings.get(identity, {})
	var request = frame.get("id")
	if binding.is_empty() or binding.get("scope") != frame.get("deviceScope") or not client.key(request):
		return
	var jobs = binding["jobs"]
	match frame.get("type"):
		"capability.invoke":
			_reserve(binding, frame, advertised[identity])
		"capability.context_scope":
			var next = frame.get("contextGeneration")
			if not client.permissions.has("capability-context") or binding["contextGeneration"] == next:
				return
			binding["contextGeneration"] = next
			for key in _menus.keys():
				if _menus[key]["scope"] == binding["scope"]:
					_menus.erase(key)
			for pending in _menu_requests.keys():
				if _menu_requests[pending] == binding["scope"]:
					_menu_requests.erase(pending)
			client.device_event.emit("context_scope", {"capabilityId": binding["id"], "version": binding["version"],
				"available": client.key(next)})
		"capability.context_ack":
			if _menu_requests.get(request) == binding["scope"]:
				_menu_requests.erase(request)
				client.device_event.emit("menu", frame.duplicate(true))
		"world.observe_ack":
			if _observation_requests.get(request) == binding["scope"]:
				_observation_requests.erase(request)
				client.device_event.emit("observation", frame.duplicate(true))
		"capability.queued_result":
			for job in jobs.values():
				if job["check"] != request or job.has("terminal") or job.get("attempted", false):
					continue
				job["check"] = ""
				if frame.get("queued") == false:
					job["denied"] = true
				if frame.get("queued") == true:
					client.device_event.emit("queued", {"actionId": job["call"]["actionId"]})
					# The callback may have changed activity or disconnected. Recheck before the effect.
					_apply(job)
				break
		"capability.receipt_ack":
			for job in jobs.values():
				if job["ack"] != request:
					continue
				job["ack"] = ""
				if ["accepted","duplicate"].has(frame.get("admission")):
					job["delivered"] = true
				client.device_event.emit("receipt", frame.duplicate(true))
				break

func _reserve(binding: Dictionary, frame: Dictionary, handlers: Dictionary) -> void:
	var request = frame["id"]
	var reply := _frame(binding, "capability.result", request)
	reply.merge({"completion": "rejected", "data": null})
	var handler = handlers.get(frame.get("method"))
	var args = frame.get("arguments")
	if client.permissions.has("capabilities") and handler is Dictionary and args is Dictionary:
		var call = frame.duplicate(true)
		call["activityId"] = args.get("activityId", "")
		var action_id = call.get("actionId")
		if not handler["queued"]:
			var data = handler["effect"].call(call)
			if data is Dictionary:
				reply["completion"] = "completed"
				reply["data"] = data
		elif client.key(action_id) and client.key(call["activityId"]):
			var jobs = binding["jobs"]
			var job = jobs.get(action_id)
			var deadline := _context_deadline(call.get("expectedContext"))
			if (job == null and jobs.size() < 512 and deadline > Time.get_ticks_msec()
				and _matches(call) and client.activity_id() == call["activityId"]):
				job = {"call": call,"handler": handler["effect"],"deadline": deadline,"generation": client.generation,
					"menu_epoch": _menu_epoch,"checks": 0,"receipts": 0,"check": "","ack": "",
					"next_check": 0,"next_receipt": 0}
				jobs[action_id] = job
				client.device_event.emit("reserved", call.duplicate(true))
			if job != null and _same_invoke(job["call"], call):
				reply["completion"] = "queued"
				reply["data"] = {"queued": true}
				if job.has("terminal"):
					job.merge({"delivered": false, "receipts": 0, "next_receipt": 0}, true)
	if client.online and _bindings.get(binding["id"] + "@" + binding["version"]) == binding:
		client.send_frame(reply)

func _same_invoke(a: Dictionary, b: Dictionary) -> bool:
	for key in ["method","actorId","arguments","expectedContext"]:
		if a.get(key) != b.get(key):
			return false
	return true

func _apply(job: Dictionary) -> void:
	job["attempted"] = true
	var call = job["call"]
	var terminal: Variant = null
	if (not client.online or job["generation"] != client.generation or client.activity_id() != call["activityId"]
		or job["menu_epoch"] != _menu_epoch or job["deadline"] <= Time.get_ticks_msec() or not _matches(call)):
		terminal = {"outcome": "not-executed", "text": "The device offer expired or its activity or connection changed."}
	else:
		terminal = job["handler"].call(call.duplicate(true))
	if not terminal is Dictionary or not ["applied","not-executed"].has(terminal.get("outcome")):
		# An invalid response after a physical attempt is not proof of non-execution.
		return
	job["terminal"] = terminal.duplicate(true)
	job["terminal"]["actionId"] = call["actionId"]
	job["next_receipt"] = Time.get_ticks_msec()
	client.device_event.emit("terminal", job["terminal"].duplicate(true))

func replay_receipts(id: String, version: String) -> void:
	var binding = _bindings.get(id + "@" + version, {})
	for job in binding.get("jobs", {}).values():
		if job.has("terminal"):
			job.merge({"delivered": false,"receipts": 0,"next_receipt": 0}, true)

func _backoff(n: int) -> int:
	return mini(4000, 250 << n)

func pump() -> void:
	var now := Time.get_ticks_msec()
	for binding in _bindings.values():
		for job in binding["jobs"].values():
			var call = job["call"]
			if job.has("terminal"):
				if job.get("delivered", false) or job["receipts"] >= 6 or job["next_receipt"] > now:
					continue
				var frame := _frame(binding, "capability.receipt", client.serial())
				frame["receipt"] = job["terminal"].duplicate(true)
				if client.send_frame(frame):
					job["ack"] = frame["id"]
					job["next_receipt"] = now + _backoff(job["receipts"])
					job["receipts"] += 1
			elif not job.get("attempted", false) and job["checks"] < 10 and job["next_check"] <= now:
				# Reconcile the original reservation even if its activity is no longer visible.
				var frame := _frame(binding, "capability.queued_check", client.serial())
				frame.merge({"actionId": call["actionId"], "activityId": call["activityId"], "method": call["method"]})
				if client.send_frame(frame):
					job["check"] = frame["id"]
					job["next_check"] = now + _backoff(job["checks"])
					job["checks"] += 1
