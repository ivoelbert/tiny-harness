// Which microphone dictation listens to. The browser knows a microphone by an id that can change, as when site data is
// cleared, so the person's choice keeps the name too.

// Chromium ends some names with a USB id or "(Built-in)", which helps nobody choose.
export const microphoneName = (label) => label.replace(/\s*\(([0-9a-f]{4}:[0-9a-f]{4}|built-in)\)$/i, "");

// The microphones to choose from. Chromium repeats the system's default as entries of their own.
export function microphones(devices) {
	return devices
		.filter(({ kind, deviceId, label }) => kind === "audioinput" && label && deviceId && deviceId !== "default" && deviceId !== "communications")
		.map(({ deviceId, groupId, label }) => ({ id: deviceId, group: groupId, name: microphoneName(label) }));
}

export const findMicrophone = (inputs, saved) =>
	saved ? inputs.find(({ id }) => id === saved.id) ?? inputs.find(({ name }) => name === saved.name) : undefined;

// The name of the microphone a track records. Chromium's default has the group of the microphone it stands for.
export function trackName(track, inputs) {
	const { deviceId, groupId } = track.getSettings();
	const input = inputs.find(({ id }) => id === deviceId) ?? inputs.find(({ group }) => group && group === groupId);
	return input?.name ?? microphoneName(track.label);
}
