extends SceneTree
# Asset-only Godot 4 compatibility smoke. No Godot runtime in the browser.
func _initialize() -> void:
	var args = OS.get_cmdline_user_args()
	if args.is_empty():
		push_error("Pass the absolute directory containing the PBR PNGs.")
		quit(2)
		return
	var directory = args[0]
	var names = ["crimson_graveyard", "soul_foundry", "frost_grave_ridge", "bloodstone_ruins", "weathered_stone"]
	var stage = Node3D.new()
	stage.name = "ArenaPbrPreview"
	for i in range(names.size()):
		var mat = StandardMaterial3D.new()
		mat.resource_name = names[i]
		var images = {}
		for channel in ["albedo", "normal", "orm"]:
			var path = directory.path_join(names[i] + "-" + channel + ".png")
			var img = Image.load_from_file(path)
			if img == null or img.is_empty() or img.get_width() != 256 or img.get_height() != 256:
				push_error("Invalid texture " + path)
				stage.free()
				quit(1)
				return
			images[channel] = img
			img.generate_mipmaps(channel == "normal")
		var normal_img: Image = images["normal"]
		var orm_img: Image = images["orm"]
		var rough_lo = 1.0
		var rough_hi = 0.0
		var vector_error = 0.0
		for y in range(0, 256, 4):
			for x in range(0, 256, 4):
				var n = normal_img.get_pixel(x,y)
				var vector = Vector3(n.r*2.0-1.0,n.g*2.0-1.0,n.b*2.0-1.0)
				vector_error = max(vector_error,abs(vector.length()-1.0))
				var r = orm_img.get_pixel(x,y).g
				rough_lo = min(rough_lo,r)
				rough_hi = max(rough_hi,r)
		if vector_error > 0.025 or rough_hi - rough_lo < 0.04:
			push_error("Invalid normals or roughness variation: " + names[i])
			stage.free()
			quit(1)
			return
		var packed = ImageTexture.create_from_image(orm_img)
		mat.albedo_texture = ImageTexture.create_from_image(images["albedo"])
		mat.normal_enabled = true
		mat.normal_texture = ImageTexture.create_from_image(normal_img)
		mat.roughness = 1.0
		mat.roughness_texture = packed
		mat.roughness_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_GREEN
		mat.metallic = 1.0
		mat.metallic_texture = packed
		mat.metallic_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_BLUE
		mat.ao_enabled = true
		mat.ao_texture = packed
		mat.ao_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_RED
		var mesh = MeshInstance3D.new()
		mesh.name = names[i]
		var plane = PlaneMesh.new()
		plane.size = Vector2(2,2)
		mesh.mesh = plane
		mesh.material_override = mat
		mesh.position = Vector3(i*2.5,0,0)
		stage.add_child(mesh)
		mesh.owner = stage
		print("%s: 3 textures, normals max error %.4f, roughness %.3f–%.3f" % [names[i],vector_error,rough_lo,rough_hi])
	if args.size() > 1:
		var scene = PackedScene.new()
		if scene.pack(stage) != OK or ResourceSaver.save(scene,args[1]) != OK:
			push_error("Could not save optional Godot inspection scene.")
			stage.free()
			quit(1)
			return
	stage.free()
	print("Godot PBR asset validation passed: five materials, 15 images.")
	quit()
