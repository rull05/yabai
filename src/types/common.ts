export type MaybePromise<T> = T | Promise<T>
export type MaybeArray<T> = T | Array<T>
export type Maybe<T> = T | undefined

export type Includes<T extends readonly any[], V> = V extends T[number] ? true : false

export type Prettify<T> = {
  [K in keyof T]: T[K]
} & {}