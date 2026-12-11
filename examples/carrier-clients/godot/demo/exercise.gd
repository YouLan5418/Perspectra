extends Node
## Automation only; ordinary demo does not attach this node.
var demo: Node
var carrier: Node
var steps: Array = []
var fixture_directory := ""
var index := 0
var expires := 0
var status_frames := {}
var last_menu := ""
var last_terminal := {}
var queued_count := 0
var snapshots := 0
var patches := 0
var snapshot_bytes := 0
var duplicates := 0
var drop_on_ack := ""
var drop_before_queue := ""
var drop_after_apply := false
var drop_before_apply := false
var hold_apply_ms := 0
var finished := false

func _init(parent_demo: Node, script: String) -> void:
	demo = parent_demo
	carrier = demo.carrier
	fixture_directory = script.get_base_dir()
	var fixture = JSON.parse_string(FileAccess.get_file_as_string(script))
	if fixture is Dictionary:
		steps = fixture.get("steps",[])
	expires = Time.get_ticks_msec() + 35000
	carrier.view_changed.connect(_view)
	carrier.input_changed.connect(_input_frame)
	carrier.device_event.connect(_device)

func _view(current: Dictionary, _keys: Array) -> void:
	if current.is_empty():
		return
	if carrier.view_version == 1:
		snapshots += 1
		snapshot_bytes = maxi(snapshot_bytes,carrier.last_frame_bytes)
	else:
		patches += 1

func _input_frame(frame: Dictionary) -> void:
	var id = frame.get("inputId","")
	status_frames[id] = frame
	print("CARRIER_INPUT " + JSON.stringify({"id":id,"type":frame.get("type"),"status":frame.get("status"),"state":frame.get("state"),"committed":frame.get("committed")}))
	if id == drop_on_ack and frame.get("type") == "player.ack" and frame.get("status") == "received":
		drop_on_ack = ""
		carrier.disconnect_peer()

func _device(event: String, content: Dictionary) -> void:
	match event:
		"menu":
			last_menu = content.get("admission","")
		"reserved":
			if content.get("method") == drop_before_queue:
				drop_before_queue = ""
				carrier.disconnect_peer()
		"queued":
			queued_count += 1
			if drop_before_apply:
				drop_before_apply = false
				carrier.disconnect_peer()
			if hold_apply_ms > 0:
				var interval = hold_apply_ms
				hold_apply_ms = 0
				OS.delay_msec(interval)
		"terminal":
			last_terminal = content
			if drop_after_apply and content.get("outcome") == "applied":
				drop_after_apply = false
				carrier.disconnect_peer()
		"receipt":
			if content.get("admission") == "duplicate":
				duplicates += 1

func finish(code: int, result: String) -> void:
	if finished:
		return
	finished = true
	_record({"step":index,"result":result,"op":steps[index].get("op","") if index < steps.size() else "","snapshots":snapshots,"patches":patches,"snapshotBytes":snapshot_bytes,
		"queued":queued_count,"duplicates":duplicates,"terminal":last_terminal.get("outcome","")})
	get_tree().quit(code)

func _record(row: Dictionary) -> void:
	print("CARRIER_STEP " + JSON.stringify(row))

func _process(_delta: float) -> void:
	if finished:
		return
	if index >= steps.size() or Time.get_ticks_msec() > expires:
		if index < steps.size() and steps[index].get("op") == "result":
			var id = steps[index].get("inputId","")
			print("CARRIER_RESULT_DIAG " + JSON.stringify({"online":carrier.online,"retired":carrier._retired.has(id),"tracked":carrier._inputs.has(id),"accepted":carrier._inputs.get(id,{}).get("recovery"),"state":carrier.input_result(id).get("state")}))
		finish(3,"missing step or timeout")
		return
	var row = steps[index]
	if _run(row):
		if not finished:
			_record({"step":index,"result":"ok","op":row.get("op","")})
		index += 1
		expires = Time.get_ticks_msec() + 35000

func _walk(root: Dictionary, path: String) -> Variant:
	var node: Variant = root
	for name in path.split("."):
		if not node is Dictionary:
			return null
		node = node.get(name)
	return node

func _option(view: Dictionary, label: String) -> Dictionary:
	for choice in view.get("actions",[]):
		if choice.get("label") == label and choice.get("kind") != "manage":
			return choice
	return {}

func _run(row: Dictionary) -> bool:
	var op = row["op"]
	var id = row.get("inputId","")
	match op:
		"reconnect":
			if row.get("afterPublication",false) and not FileAccess.file_exists(fixture_directory.path_join("director-publication.ready")):
				return false
			return carrier.reconnect()
		"replace-grant":
			var next = JSON.parse_string(demo.env("ALT_GRANT"))
			return next is Dictionary and carrier.connect_grant(next)
		"disconnected": return not carrier.online
		"drop-on-ack":
			drop_on_ack = id
			return true
		"device-config":
			drop_before_queue = row.get("dropBeforeCheck","")
			drop_after_apply = row.get("dropAfterApply",false)
			drop_before_apply = row.get("dropBeforeApply",false)
			hold_apply_ms = int(row.get("holdApplyMs",0))
			demo.device.consume = row.get("consumeMenu",false)
			demo.device.wake = row.get("wake",false)
			return true
		"device-wait":
			var counts = demo.device.counts()
			for k in counts.keys():
				if row.has(k) and row[k] != counts[k]:
					return false
			return queued_count >= row.get("queued",0) and duplicates >= row.get("duplicates",0) and last_terminal.get("outcome","") == row.get("outcome",last_terminal.get("outcome",""))
		"rejected-old-query":
			return carrier.online and not carrier.query_input(id) and carrier.input_result(id).get("state") == "unknown"
		"quit":
			finish(0,"ok")
			return true
	if not carrier.online:
		return false
	var view = carrier.current_view()
	match op:
		"wait":
			var value = _walk(view,row["path"])
			if row.has("contains"):
				if value is Array:
					return value.any(func(line):return line is Dictionary and str(line.get("text","")).contains(row["contains"]))
				return str(value).contains(row["contains"])
			return value == row.get("equals")
		"presentation":
			var rows = carrier.current_presentation()
			return carrier.has_presentation and demo.presentation.get_child_count() == row["count"] and rows.filter(func(item):return item["fallback"]).size() == row["fallback"]
		"frames":
			return snapshots >= row.get("snapshots",0) and patches >= row.get("patches",0) and snapshot_bytes >= row.get("bytes",0)
		"stale-view-baseline":
			# Corrupt only this harness's local version; the next genuine Host patch should resync.
			carrier.view_version += 1
			return true
		"input":
			return carrier.submit_input(row["kind"],row["payload"],id) == id
		"option":
			var choice := _option(view,row["label"])
			if choice.is_empty():
				return false
			var args := {}
			for field in ["arguments","npcIds","say","order"]:
				if row.has(field):
					args[field] = row[field]
			return carrier.perform(choice["id"],args,id) == id
		"result":
			var frame = status_frames.get(id,{})
			return frame.get("state") == row["state"] and frame.get("committed") == row.get("committed",frame.get("committed")) and frame.get("type") == row.get("frameType",frame.get("type"))
		"device-menu":
			last_menu = ""
			return not demo.device.menu(row["key"],row.get("characterId",""),row["value"],int(row.get("revision",-1))).is_empty()
		"device-menu-ack":
			return last_menu == row["admission"]
		"menu-choices":
			var option := _option(view,row["label"])
			return _walk(option,"argumentSchema.properties.skill.enum") == row["equals"]
		"device-replay":
			carrier.device.replay_receipts(demo.device.ID,demo.device.VERSION)
			return true
		"device-observe":
			return not carrier.device.submit_observation(demo.device.ID,demo.device.VERSION,row["observation"]).is_empty()
	return false
