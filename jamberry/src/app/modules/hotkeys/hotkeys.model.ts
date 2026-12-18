const SYMBOL_COMMAND = '\u{2318}'; // ⌘
const SYMBOL_SHIFT = '\u{21E7}'; // ⇧
const SYMBOL_LEFT = '\u{2190}'; // ←
const SYMBOL_RIGHT = '\u{2192}'; // →
const SYMBOL_UP = '\u{2191}'; // ↑
const SYMBOL_DOWN = '\u{2193}'; // ↓
const SYMBOL_RETURN = '\u{23CE}'; // ⏎
const SYMBOL_BACKSPACE = '\u{232B}'; // ⌫

export class Hotkey {
	formattedVal?: Array<string>;

	/*
	Creates a new Hotkey for Mousetrap binding

	@param    combo       mousetrap key binding
	@param    description description for the help menu
	@param    callback    method to call when key is pressed
	@param    action      the type of event to listen for (for mousetrap)
	@param    allowIn     an array of tag names to allow this combo in ('INPUT', 'SELECT', and/or 'TEXTAREA')
	@param    persistent  if true, the binding is preserved upon route changes
	 */
	constructor(
		public combo: string | Array<string>,
		public callback: (event: KeyboardEvent, combo: string) => KeyboardEvent | boolean,
		public allowIn?: Array<string>,
		public description?: string,
		public action?: string,
		public persistent?: boolean
	) {
		this.combo = (Array.isArray(combo) ? combo : [combo]);
		this.allowIn = allowIn ?? [];
		this.description = description ?? '';
	}

	get formatted(): Array<string> {
		if (!this.formattedVal) {
			const combo: string = this.combo[0];
			const sequence: Array<string> = combo.split(/\s/);
			for (let i = 0; i < sequence.length; i++) {
				sequence[i] = Hotkey.symbolize(sequence[i]);
			}
			this.formattedVal = sequence;
		}
		return this.formattedVal;
	}

	static symbolize(combo: string): string {
		const map: Record<string, string> = {
			command: SYMBOL_COMMAND,
			shift: SYMBOL_SHIFT,
			left: SYMBOL_LEFT,
			right: SYMBOL_RIGHT,
			up: SYMBOL_UP,
			down: SYMBOL_DOWN,
			return: SYMBOL_RETURN,
			backspace: SYMBOL_BACKSPACE
		};
		const comboSplit: Array<string> = combo.split('+');

		for (let i = 0; i < comboSplit.length; i++) {
			// try to resolve command / ctrl based on OS:
			if (comboSplit[i] === 'mod') {
				comboSplit[i] = (/macOS|Mac|iPhone|iPad|iPod/.test(navigator.userAgent)) ? 'command' : 'ctrl';
			}
			comboSplit[i] = map[comboSplit[i]] || comboSplit[i];
		}

		return comboSplit.join(' + ');
	}
}
