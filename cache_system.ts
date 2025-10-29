/*
 * cache_system.ts
 * マルチレイヤーキャッシュ管理システム
 * 
 * 【処理概要】
 * LRU/LFU/TTLベースのキャッシュを実装し、階層的なデータ管理を行うシステム
 * 
 * 【主な機能】
 * - 複数のキャッシュ戦略（LRU, LFU, TTL）
 * - ジェネリック型による型安全なキャッシュ
 * - キャッシュヒット率の計算と統計
 * - キャッシュウォームアップと事前ロード
 * - メモリ使用量の監視と自動削除
 * 
 * 【使用技術】
 * TypeScript型システム、ジェネリクス、インターフェース、デコレータ、Promise
 * 
 * 【実行方法】
 * tsc cache_system.ts && node cache_system.js
 */

// MARK: - 型定義
// キャッシュエントリの基本構造
interface CacheEntry<T> {
    key: string;
    value: T;
    createdAt: number;
    lastAccessedAt: number;
    accessCount: number;
    expiresAt?: number;
    size: number;
}

// キャッシュ統計情報
interface CacheStats {
    hits: number;
    misses: number;
    sets: number;
    deletes: number;
    evictions: number;
    size: number;
    maxSize: number;
    hitRate: string;
}

// キャッシュ設定
interface CacheConfig {
    maxSize: number;
    defaultTTL?: number; // Time To Live（ミリ秒）
    onEvict?: (key: string, value: any) => void;
}

// キャッシュ戦略の列挙型
enum EvictionPolicy {
    LRU = 'LRU',   // Least Recently Used
    LFU = 'LFU',   // Least Frequently Used
    FIFO = 'FIFO', // First In First Out
}

// MARK: - カスタムエラークラス
// キャッシュ操作のエラーを表現
class CacheError extends Error {
    constructor(message: string, public code: string) {
        super(message);
        this.name = 'CacheError';
    }
}

// MARK: - ベースキャッシュクラス
// 全てのキャッシュ実装の基底クラス
abstract class BaseCache<T> {
    protected cache: Map<string, CacheEntry<T>>;
    protected stats: CacheStats;
    protected config: CacheConfig;
    
    constructor(config: CacheConfig) {
        this.cache = new Map();
        this.config = config;
        this.stats = {
            hits: 0,
            misses: 0,
            sets: 0,
            deletes: 0,
            evictions: 0,
            size: 0,
            maxSize: config.maxSize,
            hitRate: '0.00%'
        };
    }
    
    // 値を取得（抽象メソッド - サブクラスで実装）
    abstract get(key: string): T | undefined;
    
    // 値を設定（抽象メソッド - サブクラスで実装）
    abstract set(key: string, value: T, ttl?: number): void;
    
    // エントリーを削除
    delete(key: string): boolean {
        const deleted = this.cache.delete(key);
        if (deleted) {
            this.stats.deletes++;
            this.stats.size--;
        }
        return deleted;
    }
    
    // 全エントリーをクリア
    clear(): void {
        this.cache.clear();
        this.stats.size = 0;
    }
    
    // キーが存在するかチェック
    has(key: string): boolean {
        return this.cache.has(key);
    }
    
    // エントリー数を取得
    size(): number {
        return this.cache.size;
    }
    
    // 統計情報を取得
    getStats(): CacheStats {
        const total = this.stats.hits + this.stats.misses;
        const hitRate = total > 0 ? (this.stats.hits / total * 100).toFixed(2) : '0.00';
        return {
            ...this.stats,
            hitRate: `${hitRate}%`
        };
    }
    
    // 統計をリセット
    resetStats(): void {
        this.stats.hits = 0;
        this.stats.misses = 0;
        this.stats.sets = 0;
        this.stats.deletes = 0;
        this.stats.evictions = 0;
    }
    
    // エントリーが期限切れかチェック
    protected isExpired(entry: CacheEntry<T>): boolean {
        if (!entry.expiresAt) return false;
        return Date.now() > entry.expiresAt;
    }
    
    // 期限切れエントリーを削除
    protected cleanupExpired(): void {
        for (const [key, entry] of this.cache.entries()) {
            if (this.isExpired(entry)) {
                this.cache.delete(key);
                this.stats.evictions++;
                this.stats.size--;
            }
        }
    }
    
    // エントリーのサイズを推定（簡易版）
    protected estimateSize(value: T): number {
        const str = JSON.stringify(value);
        return str.length;
    }
}

// MARK: - LRUキャッシュ実装
// Least Recently Used戦略のキャッシュ
class LRUCache<T> extends BaseCache<T> {
    private accessOrder: string[];
    
    constructor(config: CacheConfig) {
        super(config);
        this.accessOrder = [];
    }
    
    get(key: string): T | undefined {
        const entry = this.cache.get(key);
        
        if (!entry) {
            this.stats.misses++;
            return undefined;
        }
        
        // 期限切れチェック
        if (this.isExpired(entry)) {
            this.delete(key);
            this.stats.misses++;
            return undefined;
        }
        
        // 最終アクセス時刻を更新
        entry.lastAccessedAt = Date.now();
        entry.accessCount++;
        
        // アクセス順序を更新（末尾に移動）
        this.updateAccessOrder(key);
        
        this.stats.hits++;
        return entry.value;
    }
    
    set(key: string, value: T, ttl?: number): void {
        // 既存エントリーがある場合は削除
        if (this.cache.has(key)) {
            this.delete(key);
        }
        
        // キャッシュが満杯なら最も古いエントリーを削除
        if (this.cache.size >= this.config.maxSize) {
            this.evictLRU();
        }
        
        const now = Date.now();
        const entry: CacheEntry<T> = {
            key,
            value,
            createdAt: now,
            lastAccessedAt: now,
            accessCount: 0,
            expiresAt: ttl ? now + ttl : undefined,
            size: this.estimateSize(value)
        };
        
        this.cache.set(key, entry);
        this.accessOrder.push(key);
        this.stats.sets++;
        this.stats.size++;
    }
    
    // LRU方式で削除するエントリーを選択
    private evictLRU(): void {
        if (this.accessOrder.length === 0) return;
        
        // 最も古いエントリー（先頭）を削除
        const oldestKey = this.accessOrder.shift();
        if (oldestKey) {
            const entry = this.cache.get(oldestKey);
            this.cache.delete(oldestKey);
            this.stats.evictions++;
            this.stats.size--;
            
            // コールバックを呼び出し
            if (this.config.onEvict && entry) {
                this.config.onEvict(oldestKey, entry.value);
            }
        }
    }
    
    // アクセス順序を更新
    private updateAccessOrder(key: string): void {
        const index = this.accessOrder.indexOf(key);
        if (index > -1) {
            this.accessOrder.splice(index, 1);
            this.accessOrder.push(key);
        }
    }
}

// MARK: - LFUキャッシュ実装
// Least Frequently Used戦略のキャッシュ
class LFUCache<T> extends BaseCache<T> {
    constructor(config: CacheConfig) {
        super(config);
    }
    
    get(key: string): T | undefined {
        const entry = this.cache.get(key);
        
        if (!entry) {
            this.stats.misses++;
            return undefined;
        }
        
        if (this.isExpired(entry)) {
            this.delete(key);
            this.stats.misses++;
            return undefined;
        }
        
        // アクセス回数をインクリメント
        entry.accessCount++;
        entry.lastAccessedAt = Date.now();
        
        this.stats.hits++;
        return entry.value;
    }
    
    set(key: string, value: T, ttl?: number): void {
        if (this.cache.has(key)) {
            this.delete(key);
        }
        
        if (this.cache.size >= this.config.maxSize) {
            this.evictLFU();
        }
        
        const now = Date.now();
        const entry: CacheEntry<T> = {
            key,
            value,
            createdAt: now,
            lastAccessedAt: now,
            accessCount: 0,
            expiresAt: ttl ? now + ttl : undefined,
            size: this.estimateSize(value)
        };
        
        this.cache.set(key, entry);
        this.stats.sets++;
        this.stats.size++;
    }
    
    // LFU方式で削除するエントリーを選択
    private evictLFU(): void {
        let minAccessCount = Infinity;
        let lfuKey: string | undefined;
        
        // 最もアクセス回数が少ないエントリーを探す
        for (const [key, entry] of this.cache.entries()) {
            if (entry.accessCount < minAccessCount) {
                minAccessCount = entry.accessCount;
                lfuKey = key;
            }
        }
        
        if (lfuKey) {
            const entry = this.cache.get(lfuKey);
            this.cache.delete(lfuKey);
            this.stats.evictions++;
            this.stats.size--;
            
            if (this.config.onEvict && entry) {
                this.config.onEvict(lfuKey, entry.value);
            }
        }
    }
}

// MARK: - マルチレイヤーキャッシュ
// 複数のキャッシュ層を持つ階層的キャッシュシステム
class MultiLayerCache<T> {
    private layers: Map<string, BaseCache<T>>;
    private layerOrder: string[];
    
    constructor() {
        this.layers = new Map();
        this.layerOrder = [];
    }
    
    // キャッシュ層を追加
    addLayer(name: string, cache: BaseCache<T>): this {
        this.layers.set(name, cache);
        this.layerOrder.push(name);
        return this;
    }
    
    // 値を取得（上位層から順に探索）
    async get(key: string): Promise<T | undefined> {
        for (const layerName of this.layerOrder) {
            const layer = this.layers.get(layerName);
            if (!layer) continue;
            
            const value = layer.get(key);
            if (value !== undefined) {
                // 上位層にも値を保存（キャッシュウォームアップ）
                this.promoteToUpperLayers(key, value, layerName);
                return value;
            }
        }
        
        return undefined;
    }
    
    // 値を設定（全ての層に保存）
    async set(key: string, value: T, ttl?: number): Promise<void> {
        for (const layer of this.layers.values()) {
            layer.set(key, value, ttl);
        }
    }
    
    // 値を削除（全ての層から削除）
    async delete(key: string): Promise<void> {
        for (const layer of this.layers.values()) {
            layer.delete(key);
        }
    }
    
    // 上位層に値を昇格
    private promoteToUpperLayers(key: string, value: T, currentLayer: string): void {
        const currentIndex = this.layerOrder.indexOf(currentLayer);
        
        // 上位層に値を保存
        for (let i = 0; i < currentIndex; i++) {
            const layerName = this.layerOrder[i];
            const layer = this.layers.get(layerName);
            if (layer) {
                layer.set(key, value);
            }
        }
    }
    
    // 全層の統計情報を取得
    getAllStats(): Record<string, CacheStats> {
        const stats: Record<string, CacheStats> = {};
        for (const [name, layer] of this.layers.entries()) {
            stats[name] = layer.getStats();
        }
        return stats;
    }
    
    // 統計情報を表示
    printStats(): void {
        console.log('\n' + '='.repeat(70));
        console.log('📊 マルチレイヤーキャッシュ統計');
        console.log('='.repeat(70));
        
        for (const [name, layer] of this.layers.entries()) {
            const stats = layer.getStats();
            console.log(`\n【${name}】`);
            console.log(`  ヒット数:       ${stats.hits}`);
            console.log(`  ミス数:         ${stats.misses}`);
            console.log(`  ヒット率:       ${stats.hitRate}`);
            console.log(`  設定数:         ${stats.sets}`);
            console.log(`  削除数:         ${stats.deletes}`);
            console.log(`  追い出し数:     ${stats.evictions}`);
            console.log(`  現在のサイズ:   ${stats.size}/${stats.maxSize}`);
        }
        
        console.log('='.repeat(70));
    }
}

// MARK: - キャッシュデコレータ
// メソッドの結果をキャッシュするデコレータ（概念的な実装）
function Cacheable(ttl?: number) {
    return function (
        target: any,
        propertyKey: string,
        descriptor: PropertyDescriptor
    ) {
        const originalMethod = descriptor.value;
        const cacheKey = `${target.constructor.name}.${propertyKey}`;
        
        descriptor.value = async function (...args: any[]) {
            // 引数からキャッシュキーを生成
            const key = `${cacheKey}:${JSON.stringify(args)}`;
            
            // キャッシュから取得を試みる（グローバルキャッシュを仮定）
            // const cached = await globalCache.get(key);
            // if (cached !== undefined) return cached;
            
            // キャッシュにない場合は実行
            const result = await originalMethod.apply(this, args);
            
            // 結果をキャッシュに保存
            // await globalCache.set(key, result, ttl);
            
            return result;
        };
        
        return descriptor;
    };
}

// MARK: - データローダー（データソースのシミュレーション）
// 実際のデータベースやAPIを模擬
class DataLoader {
    private loadCount: number = 0;
    
    // データを読み込む（遅延をシミュレート）
    async load(key: string): Promise<string> {
        this.loadCount++;
        
        // データベースアクセスをシミュレート（100ms待機）
        await new Promise(resolve => setTimeout(resolve, 100));
        
        return `data_for_${key}_loaded_${this.loadCount}_times`;
    }
    
    getLoadCount(): number {
        return this.loadCount;
    }
}

// MARK: - パフォーマンステスト
// キャッシュのパフォーマンスを測定
class CachePerformanceTester {
    static async test(cache: BaseCache<string>, iterations: number): Promise<number> {
        const startTime = Date.now();
        
        // ランダムなキーでキャッシュアクセス
        for (let i = 0; i < iterations; i++) {
            const key = `key_${Math.floor(Math.random() * 100)}`;
            
            if (Math.random() > 0.3) {
                // 70%の確率で読み込み
                cache.get(key);
            } else {
                // 30%の確率で書き込み
                cache.set(key, `value_${i}`);
            }
        }
        
        return Date.now() - startTime;
    }
}

// MARK: - メイン実行部分
async function main(): Promise<void> {
    console.log('🚀 キャッシュシステム起動\n');
    
    // マルチレイヤーキャッシュを構築
    const multiCache = new MultiLayerCache<string>();
    
    // L1キャッシュ（LRU、小容量・高速）
    const l1Cache = new LRUCache<string>({
        maxSize: 10,
        defaultTTL: 5000,
        onEvict: (key, value) => console.log(`🗑️  L1から削除: ${key}`)
    });
    
    // L2キャッシュ（LFU、中容量）
    const l2Cache = new LFUCache<string>({
        maxSize: 50,
        defaultTTL: 30000,
        onEvict: (key, value) => console.log(`🗑️  L2から削除: ${key}`)
    });
    
    // L3キャッシュ（LRU、大容量）
    const l3Cache = new LRUCache<string>({
        maxSize: 200,
        onEvict: (key, value) => console.log(`🗑️  L3から削除: ${key}`)
    });
    
    multiCache
        .addLayer('L1 (LRU)', l1Cache)
        .addLayer('L2 (LFU)', l2Cache)
        .addLayer('L3 (LRU)', l3Cache);
    
    // データローダーを作成
    const loader = new DataLoader();
    
    console.log('📝 キャッシュテスト開始...\n');
    
    // テストシナリオ1: 基本的な読み書き
    console.log('【シナリオ1】基本的な読み書き');
    for (let i = 1; i <= 20; i++) {
        const key = `user_${i}`;
        await multiCache.set(key, `user_data_${i}`);
    }
    console.log('✅ 20件のデータを保存\n');
    
    // テストシナリオ2: キャッシュヒット/ミスのテスト
    console.log('【シナリオ2】キャッシュヒット/ミステスト');
    for (let i = 1; i <= 30; i++) {
        const key = `user_${i}`;
        let value = await multiCache.get(key);
        
        // キャッシュミスの場合はローダーからデータ取得
        if (value === undefined) {
            console.log(`⏳ キャッシュミス: ${key} - ローダーから取得中...`);
            value = await loader.load(key);
            await multiCache.set(key, value);
        } else {
            console.log(`✨ キャッシュヒット: ${key}`);
        }
    }
    
    console.log(`\n📊 データベースアクセス回数: ${loader.getLoadCount()}回\n`);
    
    // テストシナリオ3: パフォーマンステスト
    console.log('【シナリオ3】パフォーマンステスト');
    const iterations = 1000;
    const l1Time = await CachePerformanceTester.test(l1Cache, iterations);
    const l2Time = await CachePerformanceTester.test(l2Cache, iterations);
    
    console.log(`L1キャッシュ: ${iterations}回の操作に ${l1Time}ms`);
    console.log(`L2キャッシュ: ${iterations}回の操作に ${l2Time}ms\n`);
    
    // 統計情報を表示
    multiCache.printStats();
    
    console.log('\n🎉 テストが正常に完了しました！');
}

// エラーハンドリング付きで実行
main().catch(error => {
    console.error('❌ 予期しないエラー:', error);
    process.exit(1);
});
