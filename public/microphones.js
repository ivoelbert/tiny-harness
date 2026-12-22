// The microphone dictation listens to, chosen in Settings. The choice belongs to this device, and none means the
// system's default. A browser can give a microphone a new id, as when site data is cleared, so its name is kept too.

// Chromium ends some names with a USB id or "(Built-in)", which helps nobody choose.
const nameOf = (label) => label.replace(/\s*\(([0-9a-f]{4}:[0-9a-f]{4}|built-in)\)$/i, "");

// The microphones to choose from. Chromium repeats the system's default as entries of their own. Until the person
// allows a microphone, browsers hide the names or the ids and this is empty.
export function microphones(devices) {
	return devices
		.filter(({ kind, deviceId, label }) => kind === "audioinput" && label && deviceId && deviceId !== "default" && deviceId !== "communications")
		.map(({ deviceId, label }) => ({ id: deviceId, name: nameOf(label) }));
}

export const findMicrophone = (inputs, saved) =>
	saved ? inputs.find(({ id }) => id === saved.id) ?? inputs.find(({ name }) => name === saved.name) : undefined;

export const savedMicrophone = () => JSON.parse(localStorage.getItem("microphone"));
export function saveMicrophone(microphone) {
	if (microphone) localStorage.setItem("microphone", JSON.stringify(microphone));
	else localStorage.removeItem("microphone");
}

export const listMicrophones = async () => microphones(await navigator.mediaDevices.enumerateDevices());
const open = (deviceId) => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, ...(deviceId && { deviceId }) } });
export const closeMicrophone = (stream) => stream.getTracks().forEach(track => track.stop());

// Opens the saved microphone, or the system's default while that one is not connected. Asking for it as `ideal` is not
// enough: Chromium may then open another.
export async function openMicrophone() {
	const saved = savedMicrophone();
	if (!saved) return open();
	try {
		return await open({ exact: saved.id });
	} catch (error) {
		if (error.name === "NotAllowedError") throw error;
	}
	const stream = await open();
	const found = findMicrophone(await listMicrophones(), saved);
	if (!found) return stream;
	// It has a new id, or was busy. Names are only readable once a microphone is open.
	saveMicrophone(found);
	closeMicrophone(stream);
	return open({ exact: found.id }).catch(() => open());
}
