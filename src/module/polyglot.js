import PolyglotChatBubbles from "./ChatBubbles.js";
import { getFonts } from "./Fonts.js";
import * as providers from "./providers/_module.js";
import { LanguageProvider } from "./providers/_module.js";
import { providerKeys } from "./providers/_shared.js";
import { addSetting } from "./settings.js";

export class Polyglot {
	constructor() {
		this.knownLanguages = new Set();
		this.literateLanguages = new Set();
		this.refreshTimeout = null;
		this.FONTS = getFonts();
		// TODO consider removing this variable and let LanguageProvider handle it instead
		this.CustomFontSizes = game.settings.get("polyglot", "CustomFontSizes");
		CONFIG.fontDefinitions = foundry.utils.mergeObject(CONFIG.fontDefinitions, this.FONTS);
		this.settings = Object.fromEntries(
			["RuneRegex", "allowOOC", "checkbox", "display-translated", "enableChatFeatures", "hideTranslation", "runifyGM"]
				.map((key) => [key, game.settings.get("polyglot", key)])
		);
		Object.defineProperty(this.settings, "runeRegex", { get: () => this.settings.RuneRegex });
		Object.defineProperty(this.settings, "displayTranslated", { get: () => this.settings["display-translated"] });
	}

	/** @type {String} */
	#actorId;

	api = {
		registerModule: this.#registerModule,
		registerSystem: this.#registerSystem
	};

	/** @type {LanguageProvider} */
	provider;

	/** @type {Record<string, LanguageProvider>} */
	providers = {};

	/** @type {Record<string, unknown>} */
	settings = {};

	/** @type {TomSelect} */
	tomSelect;

	get actorId() {
		return this.#actorId ?? game.user.character?.id;
	}

	set actorId(id) {
		this.#actorId = id;
	}

	get chatElement() {
		return ui.sidebar.popouts.chat?.element || ui.chat.element;
	}

	/**
	 * @returns {String}
	 */
	get defaultLanguage() {
		return this.provider.defaultLanguage;
	}

	get omniglot() {
		return this._omniglot.slugify({ replacement: "_" });
	}

	set omniglot(lang) {
		if (lang === this._omniglot) return;
		this.provider.removeLanguage(this._omniglot);
		this.provider.addLanguage(lang);
		this._omniglot = lang;
	}

	get comprehendLanguages() {
		return this._comprehendLanguages.slugify({ replacement: "_" });
	}

	set comprehendLanguages(lang) {
		if (lang === this._comprehendLanguages) return;
		this.provider.removeLanguage(this._comprehendLanguages);
		this.provider.addLanguage(lang);
		this._comprehendLanguages = lang;
	}

	get truespeech() {
		return this._truespeech.slugify({ replacement: "_" });
	}

	set truespeech(lang) {
		if (lang === this._truespeech) return;
		this.provider.removeLanguage(this._truespeech);
		this.provider.addLanguage(lang);
		this._truespeech = lang;
	}

	/**
	 * Updates the chat messages.
	 * It has a delay because switching tokens could cause a controlToken(false) then controlToken(true) very fast.
	 * @param {Actor} actor
	 * @param {Boolean} options.controlled
	 * @param {Boolean} options.skip
	 */
	updateChatMessages(actor, { controlled = true, skip = false } = {}) {
		if (this.refreshTimeout) clearTimeout(this.refreshTimeout);
		this.refreshTimeout = setTimeout(this.updateChatMessagesDelayed.bind(this, actor, { controlled, skip }), 50);
	}

	/**
	 * Updates the last 100 messages. Loop in reverse so most recent messages get refreshed first.
	 * @param {Actor} actor
	 * @param {Boolean} options.controlled
	 * @param {Boolean} options.skip
	 * @returns {void}
	 */
	updateChatMessagesDelayed(actor, { controlled = true, skip = false }) {
		this.refreshTimeout = null;
		const ID = actor?.token?.id ?? actor?.id;

		if (!controlled) {
			this.actorId = null;
			if (this.actorId === ID) return;
		} else if (this.actorId !== ID) {
			this.actorId = ID;
		} else if (!skip) return;

		const { IC, OOC } = CONST.CHAT_MESSAGE_STYLES;
		const wasAtBottom = ui.chat.isAtBottom;
		game.messages.contents
			.slice(-CONFIG.ChatMessage.batchSize)
			.filter((m) => m.visible && (m.style === IC || (m.style === OOC && m.getFlag("polyglot", "language"))))
			.map((m) =>
				Polyglot.renderChatMessageHTML.call(this, m, document.querySelector(`[data-message-id="${m.id}"]`))
			);
		if (wasAtBottom) ui.chat.scrollBottom();
	}

	getUserLanguages(actors = []) {
		let spokenLanguages = new Set();
		let writtenLanguages = new Set();

		if (!actors.length) {
			for (const token of canvas?.tokens?.controlled ?? []) {
				if (token.actor) actors.push(token.actor);
			}
			if (game.user.character) actors.push(game.user.character);
		}

		for (let actor of actors) {
			try {
				const [spoken, written] = this.provider.getUserLanguages(actor);
				spokenLanguages = spokenLanguages.union(spoken);
				writtenLanguages = writtenLanguages.union(written);
			} catch(err) {
				console.error(`Polyglot | Failed to get languages from actor "${actor.name}".`, err);
			}
		}

		return [spokenLanguages, writtenLanguages];
	}

	updateUserLanguages() {
		if (this.provider.requiresReady && !game.ready) return;
		[this.knownLanguages, this.literateLanguages] = this.getUserLanguages();
		const defaultLanguage = this.defaultLanguage;
		if (this.knownLanguages.size === 0) {
			if (game.user.isGM) this.knownLanguages = new Set(Object.keys(this.provider.languages).sort());
			else this.knownLanguages.add(defaultLanguage);
		} else if (this.knownLanguages.has(this.omniglot)) {
			this.knownLanguages = new Set(Object.keys(this.provider.languages).sort());
		}

		if (!this.renderChatLog) return;
		const options = [];
		const optgroups = [
			{ $order: 1, id: "known", name: game.i18n.localize("POLYGLOT.KnownLanguages") },
			{ $order: 2, id: "unknown", name: game.i18n.localize("POLYGLOT.UnknownLanguages") }];
		let ownedActors = [];
		if (game.user.isGM) {
			ownedActors = game.actors.filter((actor) => actor.hasPlayerOwner);
			for (const actor of ownedActors) {
				actor.knownLanguages = this.getUserLanguages([actor])[0];
				if (
					actor.knownLanguages.has(this.omniglot)
					|| actor.knownLanguages.has(this.truespeech)
					|| actor.knownLanguages.has(this.comprehendLanguages)
				) {
					actor.knownLanguages = new Set(Object.keys(this.provider.languages).sort());
				} else if (this.truespeech) {
					actor.knownLanguages.add(this.truespeech);
				}
			}
		}
		const filteredUsers = this.provider.filterUsers(ownedActors);
		for (let lang of this.knownLanguages) {
			if (!this._isTruespeech(lang) && (lang === this.omniglot || lang === this.comprehendLanguages)) {
				continue;
			}
			const option = {
				id: lang,
				group: "known",
				label: this.provider.languages[lang]?.label || lang.capitalize(),
				$order: lang === defaultLanguage ? 1 : 1000 // Sorting Order
			};
			if (game.user.isGM) {
				if (ownedActors.length) {
					const usersThatKnowLang = filteredUsers.filter((u) =>
						ownedActors.some((actor) => actor.knownLanguages.has(lang) && actor.testUserPermission(u, "OWNER")),
					);
					const usersWithOwnedActors = usersThatKnowLang.map((u) => {
						const actorsOwnedByUser = ownedActors
							.filter((actor) => actor.knownLanguages.has(lang) && actor.testUserPermission(u, "OWNER"))
							.map((a) => a.name);
						return { ...u, actorsOwnedByUser };
					});
					if (usersWithOwnedActors.length) {
						let users = [];
						for (let user of usersWithOwnedActors) {
							const { name, color, actorsOwnedByUser } = user;
							users.push({ bgColor: color, userName: name, ownedActors: actorsOwnedByUser.join(", ") });
						}
						option.users = users;
					} else option.group = "unknown";
				} else option.group = "unknown";
			}
			options.push(option);
		}

		const select = this.chatElement.querySelector(".polyglot-lang-select select");
		let selectedLanguage = this.lastSelection || select.value || defaultLanguage;

		if (!this.tomSelect) {
			this.tomSelect = new TomSelect("#polyglot-language", {
				options,
				optgroups,
				labelField: "label",
				valueField: "id",
				optgroupField: "group",
				optgroupLabelField: "name",
				optgroupValueField: "id",
				lockOptgroupOrder: true,
				searchField: ["label"],
				sortField: [{ field: "$order" }, { field: "label" }],
				maxOptions: null,
				plugins: ["optgroup_columns"],

				create: false,
				controlInput: null,
				render: {
					option: (data, escape) => {
						if (data.users) {
							const userList = [];
							for (const user of data.users) {
								const { bgColor, userName, ownedActors } = user;
								const tooltip = `${userName} (${ownedActors})`;
								userList.push(
									`<div style="background-color: ${bgColor};" data-tooltip="${tooltip}" data-tooltip-direction="UP"></div>`,
								);
							}
							return `<div class="flexrow">
								<div>${escape(data.label)}</div>
								<div class="polyglot polyglot-user-list">${userList.join("")}</div>
							</div>`.trim();
						}
						return `<div>${escape(data.label)}</div>`;
					},
					item: (data, escape) => {
						return `<div>${game.i18n.format("POLYGLOT.SpeakingIn", { language: escape(data.label)})}</div>`;
					}
				}
			});
			if (!game.polyglot.settings.checkbox.enabled) {
				const dt = Date.now() - game.polyglot.settings.checkbox.timestamp;
				if (dt/3600000 < 8) this.toggleSelector();
				else game.settings.set("polyglot", "checkbox", { enabled: true, timestamp: Date.now() });
			}
		} else {
			this.tomSelect.close();
			this.tomSelect.clearOptions();
			this.tomSelect.addOptions(options);
		}
		if (!this.knows(selectedLanguage)) {
			selectedLanguage = this.knows(defaultLanguage) ? defaultLanguage : [...this.knownLanguages][0];
		}
		this.tomSelect.addItem(selectedLanguage);
	}

	toggleSelector() {
		const select = this.chatElement.querySelector(".polyglot-lang-select");
		if (!game.polyglot.settings.checkbox.enabled) {
			this.tomSelect.disable();
			select.dataset.tooltip = "POLYGLOT.RightClickToEnable";
			select.dataset.tooltipDirection = "LEFT";
		} else {
			this.tomSelect.enable();
			select.dataset.tooltip = "";
			if (game.tooltip.element === select) game.tooltip.deactivate();
		}
	}

	/**
	 * Generates a string using alphanumeric characters (0-9a-z)
	 * Use a seeded PRNG (pseudorandom number generator) to get consistent scrambled results.
	 *
	 * @param {string} string	The message's text.
	 * @param {string} salt		The message's id, if Randomize Runes setting is enabled (to make no two messages equal), or its language.
	 * @return {string}			The message's text with its characters scrambled by the PRNG.
	 */
	scrambleString(string, salt, lang) {
		const { rng = "default" } = this.provider.languages[lang] ?? {};
		if (rng === "none") return string;
		if (rng === "default") salt = lang;
		// const font = this._getFontStyle(lang).replace(/\d+%\s/g, "");
		const font = this.provider.getLanguageFont(lang);
		const selectedFont = this.provider.fonts[font];
		if (!selectedFont) {
			console.error(`Invalid font style '${font}'`);
			return string;
		}

		const salted_string = string + salt;
		const seed = new foundry.dice.MersenneTwister(this._hashCode(salted_string));
		const regex = this.settings.runeRegex ? /<[^>]*>|([a-zA-Z\d])/g : /<[^>]*>|(\S)/gu;
		const characters = selectedFont.alphabeticOnly
			? "abcdefghijklmnopqrstuvwxyz"
			: "abcdefghijklmnopqrstuvwxyz0123456789";

		// if (selectedFont.replace) {
		// 	Object.keys(selectedFont.replace).forEach((key) => {
		// 		const replaceRegex = new RegExp(key, "g");
		// 		string = string.replace(replaceRegex, selectedFont.replace[key]);
		// 	});
		// }
		if (selectedFont.logographical) {
			string = string.substring(0, Math.round(string.length / 2));
		}
		return string.replace(regex, (match) => {
			if (match.length > 1) return match;
			const c = characters.charAt(Math.floor(seed.random() * characters.length));
			const upper = Boolean(Math.round(seed.random()));
			return upper ? c.toUpperCase() : c;
		});
	}

	/* -------------------------------------------- */
	/*  Helpers				                        */
	/* -------------------------------------------- */

	/**
	 * Creates the Header button for Documents.
	 * @param {Document} document
	 * @param {ApplicationHeaderControlsEntry} controls
	 */
	insertHeaderButton(document, controls) {
		document.polyglot ??= {
			runes: false,
			texts: [],
			styles: []
		};
		const { runes, texts, styles } = document.polyglot;
		const IgnoreJournalFontSize = game.settings.get("polyglot", "IgnoreJournalFontSize");
		document.options.actions.polyglotToggleRunes = (ev, target) => {
			ev.preventDefault();
			document.polyglot.runes = !document.polyglot.runes;
			const spans = document.element.querySelectorAll("span.polyglot-journal");
			if (document.polyglot.runes) {
				for (let span of spans) {
					const lang = span.dataset.language;
					if (!lang) continue;
					texts.push(span.textContent);
					let spanStyle = {
						fontFamily: span.style.fontFamily,
						fontSize: span.style.fontSize,
						font: span.style.font,
					};
					if (span.children.length && span.children[0].nodeName === "SPAN") {
						spanStyle = {
							fontFamily: span.children[0].style.fontFamily,
							fontSize: span.children[0].style.fontSize,
							font: span.children[0].style.font,
						};
					}
					styles.push(spanStyle);
					span.textContent = this.scrambleString(span.textContent, document.id, lang);
					if (IgnoreJournalFontSize) span.style.fontFamily = this._getFontStyle(lang).replace(/\d+%\s/g, "");
					else span.style.font = this._getFontStyle(lang);
				}
			} else {
				let i = 0;
				for (let span of spans) {
					const lang = span.dataset.language;
					if (!lang) continue;
					span.textContent = texts[i];
					if (styles[i].font) {
						span.style.font = styles[i].font;
					} else {
						span.style.fontFamily = styles[i].fontFamily;
						span.style.fontSize = styles[i].fontSize;
					}
					i++;
				}
				document.polyglot.texts = [];
				document.polyglot.styles = [];
			}
		};
		controls.push({
			action: "polyglotToggleRunes",
			icon: runes ? "fas fa-link" : "fas fa-unlink",
			label: "POLYGLOT.ToggleRunes",
			visible: true
		});
	}

	/**
	 *
	 * @param {Document} document
	 * @param {HTMLElement} html
	 */
	scrambleSpans(document, html) {
		// eslint-disable-next-line no-unused-vars
		const [header, text, section] = html;
		const spans = section ? section.querySelectorAll("span.polyglot-journal") : header.querySelectorAll("span.polyglot-journal");
		spans.forEach((e) => {
			const lang = e.dataset.language;
			if (!lang) return;
			const conditions = !this._isTruespeech(lang)
				&& !this.isLanguageKnown(this.comprehendLanguages)
				&& !this.provider.conditions(lang);
			if (conditions) {
				e.dataset.tooltip = "????";
				e.textContent = this.scrambleString(e.textContent, document.id, lang);
				e.style.font = this._getFontStyle(lang);
			}
		});
	}

	scrambleSpansV2(document, html) {
		html.querySelectorAll("span.polyglot-journal").forEach((e) => {
			const lang = e.dataset.language;
			if (!lang) return;
			const conditions = !this._isTruespeech(lang)
				&& !this.isLanguageKnown(this.comprehendLanguages)
				&& !this.provider.conditions(lang);
			if (conditions) {
				e.dataset.tooltip = "????";
				e.textContent = this.scrambleString(e.textContent, document.id, lang);
				e.style.font = this._getFontStyle(lang);
			}
		});
	}

	knows(lang) {
		return this.knownLanguages.has(lang);
	}

	isLanguageKnown(lang) {
		return this.knownLanguages.has(lang);
	}

	isLanguageUnderstood(lang) {
		return (
			this.knownLanguages.has(this.omniglot)
			|| this.knownLanguages.has(this.comprehendLanguages)
			|| this.knownLanguages.has(this.truespeech)
			|| this._isOmniglot(lang)
			|| this._isTruespeech(lang)
		);
	}

	/**
	 *
	 * @param {String} lang
	 * @returns {Boolean}
	 */
	isLanguageknownOrUnderstood(lang) {
		return this.knows(lang) || this.isLanguageUnderstood(lang);
	}

	/* -------------------------------------------- */
	/*  Internal Helpers	                        */
	/* -------------------------------------------- */

	_allowOOC() {
		switch (this.settings.allowOOC) {
			case "a":
				return true;
			case "b":
				return game.user.isGM;
			case "c":
				return [CONST.USER_ROLES.TRUSTED, CONST.USER_ROLES.PLAYER].includes(game.user.role);
			default:
				return false;
		}
	}

	/**
	 * Generates a hash based on the input string to be used as a seed.
	 *
	 * @author https://werxltd.com/wp/2010/05/13/javascript-implementation-of-javas-string-hashcode-method/
	 *
	 * @param {string} string 	The salted string.
	 * @returns {int}
	 */
	_hashCode(string) {
		let hash = 0;
		for (let i = 0; i < string.length; i++) {
			const char = string.charCodeAt(i);
			hash = (hash << 5) - hash + char;
			hash = hash & hash;
		}
		return hash;
	}

	/**
	 * Determines if the message content is a link.
	 * @param {String} messageContent
	 * @returns {Boolean} - Whether the message content is a link to an image file or not.
	 */
	_isMessageLink(messageContent) {
		return /@|https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b(?:[-a-zA-Z0-9()@:%_+.~#?&/=]*)$/gi.test(
			messageContent,
		);
	}

	_isOmniglot(lang) {
		return lang === this.omniglot;
	}

	/**
	 * Returns if the language is the target of the Tongues Spell setting.
	 *
	 * @param {string} lang
	 * @returns {Boolean}
	 */
	_isTruespeech(lang) {
		return lang === this.truespeech;
	}

	_onGlobeClick(event) {
		event.preventDefault();
		const li = $(event.currentTarget).parents(".message");
		const message = Messages.instance.get(li.data("messageId"));
		message.polyglot_force = !message.polyglot_force;
		Polyglot.renderChatMessageHTML.call(this, message, document.querySelector(`[data-message-id="${message.id}"]`));
	}

	/**
	 *
	 * @param {string} lang 	A message's polyglot.language flag.
	 * @returns 				The alphabet of the lang or the default alphabet.
	 */
	_getFontStyle(lang) {
		const langFont = this.provider.getLanguageFont(lang);
		const defaultFont = this.provider.defaultFont;
		const font = this.provider.fonts[langFont] || this.provider.fonts[defaultFont];
		return `${font.fontSize}% ${font.fontFamily}`;
	}

	/* -------------------------------------------- */
	/*  Journal Editor		                        */
	/* -------------------------------------------- */

	getLanguagesForEditor() {
		let langs = this.provider.languages;
		if (!game.user.isGM) {
			langs = {};
			for (let lang of this.knownLanguages) {
				const data = this.provider.languages[lang];
				if (data) {
					langs[lang] = this.provider.languages[lang];
				}
			}
			for (let lang of this.literateLanguages) {
				const data = this.provider.languages[lang];
				if (data) {
					langs[lang] = this.provider.languages[lang];
				}
			}
		}
		const languages = Object.entries(langs)
			.filter(([key]) => typeof langs[key] !== "undefined")
			.map(([key, lang]) => {
				return {
					title: lang.label || "",
					inline: "span",
					classes: "polyglot-journal",
					attributes: {
						"data-tooltip": lang.label || "",
						"data-tooltip-direction": "UP",
						"data-language": key || "",
					},
				};
			});
		if (this.truespeech) {
			const truespeechIndex = languages.findIndex(
				(element) => element.attributes["data-language"] === this.truespeech,
			);
			if (truespeechIndex !== -1) languages.splice(truespeechIndex, 1);
		}
		if (this.comprehendLanguages && !this._isTruespeech(this.comprehendLanguages)) {
			const comprehendLanguagesIndex = languages.findIndex(
				(element) => element.attributes["data-language"] === this.comprehendLanguages,
			);
			if (comprehendLanguagesIndex !== -1) languages.splice(comprehendLanguagesIndex, 1);
		}
		return languages;
	}

	/* -------------------------------------------- */
	/*  API				                            */
	/* -------------------------------------------- */

	updateProvider() {
		// If the configured provider is registered use that one. If not use the default provider
		const configuredProvider = game.settings.get("polyglot", "languageProvider");
		const fallbackProvider = game.settings.settings.get("polyglot.languageProvider").default;
		this.provider = this.providers[configuredProvider] || this.providers[fallbackProvider];
	}

	/**
	 * @param {String} moduleId
	 * @param {providers.LanguageProvider} languageProvider
	 */
	#registerModule(moduleId, languageProvider) {
		const module = game.modules.get(moduleId);
		if (!module) {
			console.warn(
				`Polyglot | A module tried to register with the id "${moduleId}". However no active module with this id was found. This api registration call was ignored. If you are the author of that module please check that the id passed to "registerModule" matches the id in your manifest exactly.`,
			);
			return;
		}
		if (moduleId === "polyglot") {
			console.warn(
				`Polyglot | A module tried to register with the id "${moduleId}", which is not allowed. This api registration call was ignored. If you're the author of the module please use the id of your own module as it's specified in your manifest to register to this api.`,
			);
			return;
		}

		this.#register(`module.${module.id}`, languageProvider);
	}

	/**
	 * @param {providers.LanguageProvider} languageProvider
	 */
	#registerSystem(languageProvider) {
		this.#register(`system.${game.system.id}`, languageProvider);
	}

	/**
	 * @param {String} id
	 * @param {providers.LanguageProvider} languageProvider
	 */
	#register(id, languageProvider) {
		const providerInstance = new languageProvider(id);
		this.providers[providerInstance.id] = providerInstance;
	}

	/* -------------------------------------------- */
	/*  Hooks	                                    */
	/* -------------------------------------------- */

	static init() {
		// Assumes the first class in the file is the actual LanguageProvider class. This is better than adding an if-clause in the loop
		const supportedSystems = Object.keys(providers)
			.filter((provider) => provider !== "LanguageProvider")
			.map((provider) => provider.replace("LanguageProvider", ""))
			.join("|");
		const systemsRegex = new RegExp(`^(${supportedSystems})$`);
		let providerString = game.system.id;
		if (!systemsRegex.test(game.system.id)) {
			providerString = providerKeys[game.system.id] || "Generic";
		}

		const providerId = `native${providerString !== "Generic" ? `.${providerString}` : ""}`;
		this.providers[providerId] = new providers[`${providerString}LanguageProvider`](providerId);

		if (this.settings.enableChatFeatures) {
			Hooks.on("renderChatInput", Polyglot.renderChatInput.bind(this));
			Hooks.on("closeChatLog", Polyglot.closeChatLog);
			Hooks.on("preCreateChatMessage", Polyglot.preCreateChatMessage.bind(this));
			Hooks.on("renderChatMessageHTML", Polyglot.renderChatMessageHTML.bind(this));
			Hooks.on("createChatMessage", Polyglot.createChatMessage.bind(this));
			Hooks.on("renderActorDirectoryPF2e", (actors, html, data) => this.updateUserLanguages()); // Re-checks the user languages for the GM when activating another party on the Actors sidebar.
		}
		Hooks.on("updateActor", Polyglot.updateActor.bind(this));
		Hooks.on("controlToken", Polyglot.controlToken.bind(this));
		Hooks.on("updateUser", Polyglot.updateUser.bind(this));
		Hooks.on("updateActiveEffect", Polyglot.controlToken.bind(this));
		Hooks.on("getHeaderControlsApplicationV2", Polyglot.getHeaderControlsApplicationV2.bind(this));
		Hooks.on("renderDocumentSheetV2", Polyglot.renderDocumentSheet.bind(this));
		Hooks.on("getProseMirrorMenuDropDowns", Polyglot.getProseMirrorMenuDropDowns.bind(this));

		CONFIG.Canvas.chatBubblesClass = PolyglotChatBubbles;

		Hooks.callAll("polyglot.init", LanguageProvider);

		/** providerIds should always be sorted the same way so this should achieve a stable default. */
		const providerIds = Object.keys(this.providers);
		let defaultValue = providerIds[0];

		const module = providerIds.find((key) => key.startsWith("module."));
		if (module) defaultValue = module;

		const gameSystem = providerIds.find((key) => key.startsWith("system.") || key.includes(game.system.id));
		if (gameSystem) defaultValue = gameSystem;

		addSetting("languageProvider", {
			// Has no name or hint
			config: false,
			type: String,
			default: defaultValue,
			onChange: (s) => {
				this.languageProvider = this.providers[s];
			},
		});

		this.updateProvider();
		this.omniglot = game.settings.get("polyglot", "omniglot");
		this.comprehendLanguages = game.settings.get("polyglot", "comprehendLanguages");
		this.truespeech = game.settings.get("polyglot", "truespeech");
	}

	/**
	 * Registers settings, adjusts the bubble dimensions so the message is displayed correctly,
	 * and loads the current languages set for Comprehend Languages Spells and Tongues Spell settings.
	 */
	static async ready() {
		async function checkChanges() {
			const alphabetsSetting = game.settings.get("polyglot", "Alphabets");
			const languagesSetting = game.settings.get("polyglot", "Languages");
			const { fonts, languages } = game.polyglot.provider;
			if (
				!foundry.utils.isEmpty(foundry.utils.diffObject(alphabetsSetting, fonts))
				|| !foundry.utils.isEmpty(foundry.utils.diffObject(fonts, alphabetsSetting))
			) {
				await game.settings.set("polyglot", "Alphabets", fonts);
			}
			if (
				!foundry.utils.isEmpty(foundry.utils.diffObject(languagesSetting, languages))
				|| !foundry.utils.isEmpty(foundry.utils.diffObject(languages, languagesSetting))
			) {
				await game.settings.set("polyglot", "Languages", languages);
			}
		}
		if (this.provider.requiresReady) {
			Hooks.once("polyglot.languageProvider.ready", async () => {
				this.updateUserLanguages();
				await checkChanges();
			});
		} else {
			this.updateUserLanguages();
			await checkChanges();
		}
		Hooks.callAll("polyglot.ready", LanguageProvider);
	}

	static renderChatInput(chatlog, elements) {
		const chatMessage = elements["#chat-message"];
		const polyglotSelect = document.querySelector(".polyglot-lang-select")
			?? chatlog.element.querySelector(".polyglot-lang-select");
		if ((!ui.sidebar.expanded && !chatlog.isPopout) || !chatlog.active) {
			if (polyglotSelect) polyglotSelect.hidden = true;
			return;
		} else if (polyglotSelect) {
			polyglotSelect.hidden = false;
			chatMessage.insertAdjacentElement("beforebegin", polyglotSelect);
			return;
		}

		this.renderChatLog = true;
		const polyglotDiv = document.createElement("div");
		polyglotDiv.setAttribute("id", "polyglot");
		polyglotDiv.classList.add("polyglot", "polyglot-lang-select", "flexrow");
		polyglotDiv.innerHTML = "<select id='polyglot-language' name='polyglot-language'></select>";
		polyglotDiv.addEventListener("contextmenu", async () => {
			const setting = !game.polyglot.settings.checkbox.enabled;
			await game.settings.set("polyglot", "checkbox", { enabled: setting, timestamp: Date.now() });
			this.toggleSelector();
		});
		chatMessage.insertAdjacentElement("beforebegin", polyglotDiv);
		polyglotDiv.querySelector("select").addEventListener("change", (ev) => {
			const lang = ev.target.value;
			this.lastSelection = lang;
		});
		this.updateUserLanguages();
	}

	static closeChatLog(chatlog) {
		const polyglotSelect = document.querySelector(".polyglot-lang-select");
		if (!ui.sidebar.expanded && polyglotSelect) polyglotSelect.hidden = true;
	}

	static updateActor(actor, data, options, userId) {
		if (actor.hasPlayerOwner && actor.testUserPermission(game.user, "OWNER")) {
			this.updateUserLanguages();
			if (this.settings.enableChatFeatures) this.updateChatMessages(actor);
		}
	}

	/**
	 *
	 * @param {Token} token
	 * @param {Boolean} controlled
	 */
	static controlToken(token, controlled) {
		this.updateUserLanguages();
		if (this.settings.enableChatFeatures) this.updateChatMessages(token.actor, { controlled });
	}

	/**
	 * Updates the languages in the Languages selector and the messages that are readable by the character.
	 */
	static updateUser(user, data, options, userId) {
		if (data.flags?.polyglot) {
			this.provider.getDefaultLanguage();
		}
	}

	/**
	 * Adds the selected language to the message's flag.
	 * @param {ChatMessage} message
	 * @param {Object} data
	 * @param {Object} options
	 * @param {String} userId
	 * @returns {Boolean}
	 */
	static preCreateChatMessage(message, data, options, userId) {
		const { flags, rolls, style } = message;
		const { IC, OOC } = CONST.CHAT_MESSAGE_STYLES;

		if (!this.tomSelect || this.tomSelect.isDisabled) return true;
		if (this._isMessageLink(data.content)) return true;
		if (/\[\[(.*?)\]\]/g.test(data.content) || rolls?.length) return true;
		if (style !== IC && (style !== OOC || !this._allowOOC())) return true;

		// Meant for systems with odd message handling (e.g. PF2e)
		if (Object.hasOwn(options, "messageMode") && options.messageMode === undefined) return true;

		// Message preprended by /desc from either Cautious GM Tools or Narrator Tools modules
		if (flags?.cgmp?.subType === 1) return true;
		if (["description", "narration", "notification"].includes(flags?.["narrator-tools"]?.type)) return true;

		const lang = this.chatElement.querySelector("select#polyglot-language").value;
		if (lang && !data.flags?.polyglot?.language) message.updateSource({ "flags.polyglot.language": lang });
		return true;
	}

	/**
	 * Renders the messages, scrambling the text if it is not known by the user (or currently selected character)
	 * and adding the indicators ("Translated From" text and the globe icon).
	 *
	 * @param {ChatMessage} message		The ChatMessage document being rendered
	 * @param {HTMLElement} html 			The pending HTML as a HTMLElement object
	 * @param {Object} data 					The input data provided for template rendering
	 *
	 * @var {Boolean} known				Determines if the actor actually knows the language, rather than being affected by Comprehend Languages or Tongues
	 */
	static renderChatMessageHTML(message, html, data = {}) {
		const lang = message.getFlag("polyglot", "language");
		if (!lang || !message.visible) return;

		if (this.provider.requiresReady && !game.ready) {
			Hooks.once("polyglot.languageProvider.ready", () => {
				Polyglot.renderChatMessageHTML.call(this, message, html, data);
			});
			return;
		}
		if (!this.knownLanguages.size) this.updateUserLanguages();
		const language = this.provider.languages?.[lang]?.label || lang;
		const known = this.isLanguageKnown(lang);
		const understood = this.isLanguageUnderstood(lang);
		const { character, isGM } = game.user;
		const { displayTranslated, hideTranslation, runifyGM } = this.settings;
		if (isGM && !runifyGM) message.polyglot_unknown = false;
		else {
			message.polyglot_unknown =
				!this._isTruespeech(lang) && !known && (character || isGM ? !understood : true);
		}
		const forceTranslation = message.polyglot_force || !message.polyglot_unknown;
		const messageContent = html.querySelector(".message-content");

		const content = document.createElement("div");
		content.classList.add("polyglot-original-text");
		content.style.font = this._getFontStyle(lang);
		content.innerHTML = this.scrambleString(message.content, message.id, lang);

		const translation = document.createElement("div");
		translation.classList.add("polyglot-translation-text");
		translation.setAttribute("data-tooltip", language);
		translation.setAttribute("data-tooltip-direction", "UP");
		translation.innerHTML = message.content;

		if (
			displayTranslated
			&& (lang !== this.provider.defaultLanguage || message.polyglot_unknown)
		) {
			messageContent.innerText = "";
			messageContent.append(content);

			if (
				forceTranslation
				|| (!this._isTruespeech(lang) && !message.polyglot_unknown && (isGM || !hideTranslation))
			) {
				messageContent.append(translation);
			}
		} else if (!forceTranslation && message.polyglot_unknown) {
			messageContent.replaceChildren(content);
		}

		if (isGM || ((known || understood) && !hideTranslation)) {
			let color = "red";
			if ((isGM && !runifyGM) || known) color = "green";
			else if (understood) color = "blue";
			const clickable = isGM && (runifyGM || !displayTranslated);
			const button = document.createElement("a");
			button.className = `polyglot-message-language ${clickable ? "" : "unclickable"}`;
			button.innerHTML = `<i class="fas fa-globe" style="color:${color}"></i>`;
			if (isGM || known || this._isTruespeech(lang)) {
				button.dataset.tooltip = language;
				button.dataset.tooltipDirection = "LEFT";
			}

			const metadata = html.querySelector(".message-metadata");
			const existing = metadata.querySelector(".polyglot-message-language");
			if (existing) metadata.removeChild(existing);

			metadata.append(button);
			if (clickable) {
				button.addEventListener("click", this._onGlobeClick.bind(this));
			}
		}
	}

	/**
	 * This is required for when Polyglot tries to update messages that have no language set.
	 * This is essential for compatibility with modules that create messages (see https://github.com/mclemente/fvtt-module-polyglot/pull/285).
	 * @param {ChatMessage} message
	 * @param {Object} options
	 * @param {String} userId
	 * @returns {Boolean}
	 */
	static createChatMessage(message, options, userId) {
		return !(this._isMessageLink(message.content)
			|| (message.style === CONST.CHAT_MESSAGE_STYLES.OOC && !this._allowOOC()));
	}

	/**
	 * Adds the scrambling button to the document's header in case user is the owner and scrambles text written in languages.
	 * Special case for Pages due to their ownership working a bit differently.
	 *
	 * @param {Document} journalTextPageSheet		A JournalTextPageSheet document.
	 * @param {*} param1
	 * @param {*} data
	 * @returns
	 */
	static renderDocumentSheet(sheet, html, data) {
		const isOwnerOrGM = sheet.document?.isOwner || game.user.isGM;
		const isEditable = data.editable;
		const hasPolyglotSelector = html.querySelectorAll("span.polyglot-journal").length;

		if (hasPolyglotSelector && !isOwnerOrGM && !isEditable) {
			this.scrambleSpansV2(sheet, html);
		}
	}

	static getHeaderControlsApplicationV2(app, controls) {
		if (!app.document?.isOwner && !game.user.isGM) return;
		const isJournal = app.document?.constructor.metadata.name === "JournalEntry";
		const hasPolyglotSelector = app.element.querySelectorAll("span.polyglot-journal").length;
		if ((isJournal && app.document.pages.size) || hasPolyglotSelector) {
			this.insertHeaderButton(app, controls);
		}
	}

	static getProseMirrorMenuDropDowns(menu, items) {
		if (!items?.format) return;
		items.format.entries.push({
			action: "polyglot",
			title: "Polyglot",
			children: this.getLanguagesForEditor()
				.map((l) => {
					return {
						action: l.attributes["data-language"],
						title: l.title,
						mark: menu.schema.marks.span,
						attrs: { class: "polyglot-journal", ...l.attributes },
						cmd: ProseMirror.commands.toggleMark(menu.schema.marks.span, {
							_preserve: {
								class: "polyglot-journal",
								...l.attributes
							}
						})
					};
				})
		});
	}

	/* -------------------------------------------- */
	/*  Legacy Support	                            */
	/* -------------------------------------------- */

	activeEditorLogic() {}

	get known_languages() {
		return this.knownLanguages;
	}

	get literate_languages() {
		return this.literateLanguages;
	}

	get LanguageProvider() {
		return this.provider;
	}

	get languageProvider() {
		return this.provider;
	}
}
