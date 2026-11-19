const generations = new WeakMap<HTMLElement, number>();

/** 记录块每次开始渲染时取新代次；异步补齐前用它确认本次渲染没被后一次取代 */
export function nextBlockRender(el: HTMLElement): number {
	const gen = (generations.get(el) ?? 0) + 1;
	generations.set(el, gen);
	return gen;
}

export function isCurrentBlockRender(el: HTMLElement, gen: number): boolean {
	return generations.get(el) === gen;
}
