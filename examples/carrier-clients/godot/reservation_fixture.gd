extends SceneTree
## Exercise the real device code offline on the owning SceneTree thread.
class Endpoint extends "res://carrier_client.gd":
	var sent: Array = []
	var attempts := 0

	func send_frame(frame: Dictionary) -> bool:
		sent.append(frame)
		return true

	func change_activity(id: String) -> void:
		_view = {"activity": {"active": not id.is_empty(), "id": id}}
		device.clear_menus()

	func exercise(mode: String) -> Dictionary:
		change_activity("A")
		device.register_handler("mirror", "1", "align", true, func(_call):
			attempts += 1
			return null if mode == "unknown" else {"outcome": "applied"})
		permissions = ["capabilities"]
		online = true
		device.bind([{"id":"mirror", "version":"1", "deviceScope":"scope", "registered":true, "online":true}])
		var header = {"capabilityId":"mirror", "version":"1", "deviceScope":"scope"}
		device.receive(header.merged({"type":"capability.invoke", "id":"request", "actionId":"original",
			"method":"align", "arguments":{"activityId":"A"}}))
		if mode in ["before","denied"]:
			change_activity("")
		device.pump()
		var checks = sent.filter(func(x): return x["type"] == "capability.queued_check")
		if mode in ["during","returned"]:
			change_activity("B")
		if mode == "returned":
			change_activity("A")
		if not checks.is_empty():
			var reply = header.merged({"type":"capability.queued_result", "id":checks[0]["id"], "queued":mode!="denied"})
			device.receive(reply)
			device.receive(reply)
		device.pump()
		change_activity("")
		device.replay_receipts("mirror","1")
		device.pump()
		return {"reservation":sent[0]["completion"], "checked":null if checks.is_empty() else checks[0]["activityId"],
			"attempts":attempts, "receipts":sent.filter(func(x):return x.has("receipt")).map(func(x):return x["receipt"])}

	func menus(read_view: bool) -> Array:
		if read_view:
			change_activity("A")
		device.advertise("mirror","1")
		permissions = ["capability-context"]
		if read_view:
			permissions.append("view")
		online = true
		device.bind([{"id":"mirror", "version":"1", "deviceScope":"scope", "registered":true, "online":true,
			"contextGeneration":"alpha"}])
		device.publish_menu("mirror","1","skills","",{},7)
		for generation_id in ["alpha","beta",null]:
			if read_view and generation_id == "alpha":
				device.clear_menus()
			device.receive({"type":"capability.context_scope", "id":serial(), "capabilityId":"mirror", "version":"1",
				"deviceScope":"scope", "contextGeneration":generation_id})
			device.publish_menu("mirror","1","skills","",{})
		return sent

func _initialize() -> void:
	var results := {}
	for mode in ["before","during","returned","denied","unknown","applied"]:
		var endpoint := Endpoint.new()
		results[mode] = endpoint.exercise(mode)
		endpoint.free()
	for read_view in [true,false]:
		var device_client := Endpoint.new()
		results["withView" if read_view else "withoutView"] = device_client.menus(read_view)
		device_client.free()
	print("RESERVATIONS " + JSON.stringify(results))
	quit()
