extends Control

const Client = preload("../carrier_client.gd")
const Observatory = preload("observatory.gd")
const Exercise = preload("exercise.gd")
var carrier = Client.new()
var device = Observatory.new(carrier)
var exercise: Node
var status: Label
var history: RichTextLabel
var actions: VBoxContainer
var presentation: HBoxContainer
var last_input := ""

static func env(field: String) -> String:
	return OS.get_environment("PERSPECTRA_CARRIER_" + field)

func _ready() -> void:
	_build_ui()
	if env("OBSERVATORY") == "1":
		device.register()
	carrier.session_ready.connect(func(): status.text = "Perspectra connected")
	carrier.disconnected.connect(func(): status.text = "Disconnected")
	carrier.view_changed.connect(_show_view)
	if env("DIRECTOR_PRESENTATION") == "1":
		carrier.enable_presentation(["garden.guide"])
		carrier.presentation_changed.connect(_show_presentation)
	carrier.input_changed.connect(func(frame): status.text = str(frame.get("state",frame.get("status","Connected"))))
	add_child(carrier)
	if not env("SCRIPT").is_empty():
		exercise = Exercise.new(self,env("SCRIPT"))
		add_child(exercise)
	if not carrier.connect_grant({"url":env("URL"),"token":env("TOKEN"),"instanceId":env("INSTANCE"),
		"worldId":env("WORLD"),"branchId":env("BRANCH"),"playerId":env("PLAYER")}):
		status.text = "Start through the local Host demo"
		if exercise != null:
			exercise.finish(3,"grant refused")

func _build_ui() -> void:
	var panel := VBoxContainer.new()
	panel.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	add_child(panel)
	var font := SystemFont.new()
	font.font_names = PackedStringArray(["Microsoft YaHei","Noto Sans CJK SC","Segoe UI"])
	var theme_local := Theme.new()
	theme_local.default_font = font
	panel.theme = theme_local
	status = Label.new()
	status.text = "Connecting"
	panel.add_child(status)
	presentation = HBoxContainer.new()
	panel.add_child(presentation)
	history = RichTextLabel.new()
	history.size_flags_vertical = Control.SIZE_EXPAND_FILL
	panel.add_child(history)
	var composer := HBoxContainer.new()
	panel.add_child(composer)
	var entry := LineEdit.new()
	entry.placeholder_text = "说点什么"
	entry.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	composer.add_child(entry)
	var send := Button.new()
	send.text = "发送"
	send.pressed.connect(func():
		if not entry.text.strip_edges().is_empty():
			var result = carrier.speak(entry.text)
			if not result.is_empty():
				last_input = result
				entry.clear())
	composer.add_child(send)
	var reconnect := Button.new()
	reconnect.text = "重连"
	reconnect.pressed.connect(func():carrier.reconnect())
	composer.add_child(reconnect)
	var check := Button.new()
	check.text = "查询上次输入"
	check.pressed.connect(func(): carrier.query_input(last_input))
	composer.add_child(check)
	actions = VBoxContainer.new()
	panel.add_child(actions)

func _show_presentation(entities: Array) -> void:
	for child in presentation.get_children():
		presentation.remove_child(child)
		child.queue_free()
	for row in entities:
		var badge := VBoxContainer.new()
		var marker := ColorRect.new()
		marker.custom_minimum_size = Vector2(36, 16) if row["fallback"] else Vector2(80, 28)
		marker.color = Color.SLATE_GRAY if row["fallback"] else Color.SEA_GREEN
		badge.add_child(marker)
		var caption := Label.new()
		caption.text = ("占位：" if row["fallback"] else "本地原型：") + row["visualArchetypeId"]
		badge.add_child(caption)
		presentation.add_child(badge)

func _show_view(view: Dictionary, _fields: Array) -> void:
	history.clear()
	var scene = view.get("scene",{})
	history.add_text(str(scene.get("locationName",""))+"\n")
	for row in view.get("history",[]).slice(-20):
		history.add_text(str(row.get("speaker",""))+"： "+str(row.get("text",""))+"\n")
	for button in actions.get_children():
		actions.remove_child(button)
		button.queue_free()
	for row in view.get("actions",[]):
		if row.get("kind") == "manage":
			continue
		var button := Button.new()
		button.text = row.get("label",row.get("id",""))
		button.disabled = row.get("participantSelection") != null or not row.get("argumentSchema",{}).get("required",[]).is_empty()
		button.pressed.connect(func():last_input=carrier.perform(row["id"]))
		actions.add_child(button)
