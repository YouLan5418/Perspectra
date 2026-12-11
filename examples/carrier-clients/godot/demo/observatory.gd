extends RefCounted
## Sample game glue; independent of WebSocket messages.
const ID := "unity-observatory"
const VERSION := "0.1.0"
var carrier: Node
var consume := false
var wake := false
var last_scope := ""
var rooms := {}
var values := {}

func _init(owner: Node) -> void:
	carrier = owner

func register() -> void:
	carrier.device.register_handler(ID,VERSION,"progress",false,func(call):return progress(call))
	carrier.device.register_handler(ID,VERSION,"align",true,func(call):return operate(call))
	carrier.device.register_handler(ID,VERSION,"seal",true,func(call):return operate(call))
	carrier.session_ready.connect(func():last_scope=carrier.device.device_scope(ID,VERSION))

func progress(call: Dictionary) -> Dictionary:
	var room = rooms.get(call["deviceScope"],{}).get(call["activityId"],{})
	return {"activityId":call["activityId"],"aligned":room.has("align"),"sealed":room.has("seal"),
		"alignActionId":room.get("align",""),"sealActionId":room.get("seal","")}

func menu(key: String, actor: String, value: Dictionary, revision: int = -1) -> String:
	var request = carrier.device.publish_menu(ID,VERSION,key,actor,value,revision)
	if not request.is_empty():
		values[JSON.stringify([key,actor])] = value.duplicate(true)
	return request

func operate(call: Dictionary) -> Dictionary:
	var scope = call["deviceScope"]
	var activity = call["activityId"]
	if not rooms.has(scope):
		rooms[scope] = {}
	if not rooms[scope].has(activity):
		rooms[scope][activity] = {}
	var room = rooms[scope][activity]
	var method = call["method"]
	if room.has(method) or (method == "seal" and not room.has("align")):
		return {"outcome":"not-executed","text":"The observatory did not move."}
	room[method] = call["actionId"]
	if method == "align" and consume:
		for claim in call.get("expectedContext",[]):
			var actor = claim.get("characterId","")
			var key = claim["key"]
			var value = values.get(JSON.stringify([key,actor]),{}).duplicate(true)
			value["skills"] = []
			menu(key,actor,value)
	if method == "align":
		return {"outcome":"applied","text":"The brass mirror is aligned.","data":{"activityId":activity}}
	var receipt := {"outcome":"applied","text":"The relay is sealed.","data":progress(call)}
	if wake:
		receipt["wakeCharacter"] = true
	return receipt

func counts() -> Dictionary:
	var result = carrier.device.counts(ID,VERSION)
	var local = rooms.get(last_scope,{}).values()
	result["alignCount"] = local.filter(func(room):return room.has("align")).size()
	result["sealCount"] = local.filter(func(room):return room.has("seal")).size()
	return result
