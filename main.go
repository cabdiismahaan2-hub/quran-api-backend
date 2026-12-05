package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const defaultAPIBase = "https://api.alquran.cloud/v1"

type Reciter struct {
	Edition      string `json:"edition"`
	AudioEdition string `json:"-"`
	Name         string `json:"name"`
	Provider     string `json:"provider"`
	SourceID     int    `json:"-"`
	Folder       string `json:"-"`
	Style        string `json:"style"`
}

var reciters = []Reciter{
	{Edition:"ar.alafasy", Name:"Mishary Rashid Alafasy", Provider:"alquran-cloud", Style:"Murattal"},
	{Edition:"ar.yasser", Name:"Yasir Al-Dosari", Provider:"quran-project", SourceID:4, Style:"Murattal"},
	{Edition:"ar.nasser", Name:"Nasser Al-Qatami", Provider:"quran-project", SourceID:3, Style:"Murattal"},
	{Edition:"ar.shatri", Name:"Abu Bakr Al-Shatri", Provider:"quran-project", SourceID:2, Style:"Murattal"},
	{Edition:"ar.hani", Name:"Hani Ar-Rifai", Provider:"quran-project", SourceID:5, Style:"Murattal"},
	{Edition:"ar.abdulbasit", Name:"Abdul Basit Abdus Samad", Provider:"everyayah", Folder:"Abdul_Basit_Murattal_64kbps", Style:"Murattal"},
	{Edition:"ar.abdulbasitmujawwad", Name:"Abdul Basit Abdus Samad", Provider:"everyayah", Folder:"Abdul_Basit_Mujawwad_128kbps", Style:"Mujawwad"},
	{Edition:"ar.husary", Name:"Mahmoud Khalil Al-Husary", Provider:"alquran-cloud", Style:"Murattal"},
	{Edition:"ar.minshawi", Name:"Mohamed Siddiq Al-Minshawi", Provider:"alquran-cloud", Style:"Murattal"},
	{Edition:"ar.minshawimujawwad", Name:"Mohamed Siddiq Al-Minshawi", Provider:"alquran-cloud", Style:"Mujawwad"},
	{Edition:"ar.sudais", Name:"Abdul Rahman Al-Sudais", Provider:"everyayah", Folder:"Abdurrahmaan_As-Sudais_192kbps", Style:"Murattal"},
	{Edition:"ar.shuraim", Name:"Saud Al-Shuraim", Provider:"everyayah", Folder:"Saood_ash-Shuraym_128kbps", Style:"Murattal"},
	{Edition:"ar.ajamy", AudioEdition:"ar.ahmedajamy", Name:"Ahmed Al-Ajmy", Provider:"alquran-cloud", Style:"Murattal"},
	{Edition:"ar.hudhaify", Name:"Ali Al-Hudhaify", Provider:"alquran-cloud", Style:"Murattal"},
	{Edition:"ar.muhammadayoub", Name:"Muhammad Ayyub", Provider:"everyayah", Folder:"Muhammad_Ayyoub_128kbps", Style:"Murattal"},
	{Edition:"ar.muhammadjibreel", Name:"Muhammad Jibreel", Provider:"alquran-cloud", Style:"Murattal"},
}

var reciterByEdition = func() map[string]Reciter {
	m := make(map[string]Reciter, len(reciters))
	for _, r := range reciters { m[r.Edition] = r }
	return m
}()

type cacheEntry struct { data json.RawMessage; created time.Time }
type cacheFlight struct { done chan struct{}; data json.RawMessage; err error }
type responseCache struct {
	mu sync.Mutex
	items map[string]cacheEntry
	flights map[string]*cacheFlight
	ttl, stale time.Duration
	max int
}
func newCache() *responseCache {
	return &responseCache{items:map[string]cacheEntry{}, flights:map[string]*cacheFlight{},
		ttl:envDuration("CACHE_TTL_MS", 6*time.Hour), stale:envDuration("CACHE_STALE_MS", 24*time.Hour), max:envInt("CACHE_MAX_ENTRIES",300)}
}
func (c *responseCache) get(key string) (json.RawMessage, bool, bool) {
	c.mu.Lock(); defer c.mu.Unlock()
	e, ok := c.items[key]; if !ok { return nil,false,false }
	age := time.Since(e.created)
	if age > c.ttl+c.stale { delete(c.items,key); return nil,false,false }
	return e.data, age <= c.ttl, true
}
func (c *responseCache) set(key string, data json.RawMessage) {
	c.mu.Lock(); defer c.mu.Unlock()
	if len(c.items) >= c.max { for k := range c.items { delete(c.items,k); break } }
	c.items[key] = cacheEntry{data:append(json.RawMessage(nil),data...), created:time.Now()}
}
func (c *responseCache) fetch(ctx context.Context, key, base string, client *http.Client) (json.RawMessage,error) {
	cached,fresh,exists := c.get(key)
	if fresh { return cached,nil }
	c.mu.Lock()
	if f,ok := c.flights[key]; ok {
		c.mu.Unlock()
		select { case <-f.done: return f.data,f.err; case <-ctx.Done(): return nil,ctx.Err() }
	}
	f := &cacheFlight{done:make(chan struct{})}; c.flights[key]=f; c.mu.Unlock()
	defer func(){ c.mu.Lock(); delete(c.flights,key); close(f.done); c.mu.Unlock() }()
	req,err := http.NewRequestWithContext(ctx,http.MethodGet,base+key,nil)
	if err != nil { f.err=err; return nil,err }
	req.Header.Set("Accept","application/json")
	resp,err := client.Do(req)
	if err == nil {
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK { err=fmt.Errorf("upstream status %d",resp.StatusCode) } else {
			var payload struct { Code int `json:"code"`; Data json.RawMessage `json:"data"` }
			if decodeErr:=json.NewDecoder(resp.Body).Decode(&payload); decodeErr != nil { err=decodeErr
			} else if payload.Code != http.StatusOK || len(payload.Data)==0 || string(payload.Data)=="null" { err=errors.New("invalid upstream payload")
			} else { c.set(key,payload.Data); f.data=payload.Data; return f.data,nil }
		}
	}
	if exists { log.Printf("using stale Quran cache for %s after upstream error: %v",key,err); f.data=cached; return cached,nil }
	f.err=err
	return nil,err
}

type app struct { apiBase string; defaultReciter string; cache *responseCache; client *http.Client; limiter *rateLimiter }
type rateWindow struct { start time.Time; count int }
type rateLimiter struct { mu sync.Mutex; windows map[string]rateWindow; limit int }
func newRateLimiter(limit int) *rateLimiter { return &rateLimiter{windows:map[string]rateWindow{},limit:limit} }
func (r *rateLimiter) allow(ip string) bool {
	r.mu.Lock(); defer r.mu.Unlock()
	now:=time.Now(); w:=r.windows[ip]
	if now.Sub(w.start)>=time.Minute { w=rateWindow{start:now} }
	w.count++; r.windows[ip]=w
	if len(r.windows)>10000 { for k,v:=range r.windows { if now.Sub(v.start)>2*time.Minute { delete(r.windows,k) } } }
	return w.count<=r.limit
}

func envInt(key string, fallback int) int { if v,e:=strconv.Atoi(os.Getenv(key)); e==nil && v>0 { return v }; return fallback }
func envDuration(key string, fallback time.Duration) time.Duration { if v,e:=strconv.Atoi(os.Getenv(key)); e==nil && v>0 { return time.Duration(v)*time.Millisecond }; return fallback }
func parseSurah(v string) (int,bool) { n,e:=strconv.Atoi(v); return n,e==nil && n>=1 && n<=114 }
func reciterFor(v, fallback string) (Reciter,bool) { if v=="" { v=fallback }; r,ok:=reciterByEdition[v]; return r,ok }
func audioEdition(r Reciter) string { if r.AudioEdition!="" { return r.AudioEdition }; return r.Edition }
func quranProjectURL(r Reciter,surah,ayah int) string { return fmt.Sprintf("https://the-quran-project.github.io/Quran-Audio/Data/%d/%d_%d.mp3",r.SourceID,surah,ayah) }
func everyAyahURL(r Reciter,surah,ayah int) string { return fmt.Sprintf("https://everyayah.com/data/%s/%03d%03d.mp3",r.Folder,surah,ayah) }
func audioURL(r Reciter,surah,ayah int) string { if r.Provider=="quran-project" { return quranProjectURL(r,surah,ayah) }; if r.Provider=="everyayah" { return everyAyahURL(r,surah,ayah) }; return "" }
func (a *app) upstream(ctx context.Context,path string) (json.RawMessage,error) { return a.cache.fetch(ctx,path,a.apiBase,a.client) }
func writeJSON(w http.ResponseWriter,status int,v any) { w.Header().Set("Content-Type","application/json; charset=utf-8"); w.WriteHeader(status); _=json.NewEncoder(w).Encode(v) }
func fail(w http.ResponseWriter,status int,msg string) { writeJSON(w,status,map[string]string{"error":msg}) }
func (a *app) handler() http.Handler {
	mux:=http.NewServeMux()
	mux.HandleFunc("GET /health",func(w http.ResponseWriter,r *http.Request){ w.Header().Set("Cache-Control","no-store"); writeJSON(w,200,map[string]any{"ok":true,"service":"quran-api-backend"}) })
	mux.HandleFunc("GET /api/surahs",a.handleSurahs)
	mux.HandleFunc("GET /api/surahs/{number}",a.handleSurah)
	mux.HandleFunc("GET /api/surahs/{number}/verses",a.handleVerses)
	mux.HandleFunc("GET /api/reciters",a.handleReciters)
	mux.HandleFunc("GET /api/surahs/{number}/audio",a.handleSurahAudio)
	mux.HandleFunc("GET /api/ayah/{number}/audio",a.handleAyahAudio)
	return http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
		w.Header().Set("X-Content-Type-Options","nosniff"); w.Header().Set("X-Frame-Options","DENY"); w.Header().Set("Referrer-Policy","no-referrer")
		origin:=r.Header.Get("Origin")
		origins:=strings.Split(os.Getenv("CORS_ORIGINS"),",")
		allowed:=len(origins)==0 || strings.TrimSpace(origins[0])=="" || strings.TrimSpace(origins[0])=="*"
		for _,o:=range origins { if strings.TrimSpace(o)==origin && origin!="" { allowed=true } }
		if origin!="" && allowed { w.Header().Set("Access-Control-Allow-Origin",origin); w.Header().Add("Vary","Origin") }
		w.Header().Set("Access-Control-Allow-Methods","GET, HEAD, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers","Content-Type")
		w.Header().Set("Access-Control-Max-Age","86400")
		if r.Method==http.MethodOptions { w.WriteHeader(http.StatusNoContent); return }
		if r.Method!=http.MethodGet && r.Method!=http.MethodHead { fail(w,405,"Method not allowed"); return }
		if strings.HasPrefix(r.URL.Path,"/api/") {
			ip,_,_:=net.SplitHostPort(r.RemoteAddr); if ip=="" { ip=r.RemoteAddr }
			if !a.limiter.allow(ip) { fail(w,429,"Codsiyo badan ayaa la diray. Fadlan wax yar sug."); return }
		}
		mux.ServeHTTP(w,r)
	})
}
func (a *app) handleSurahs(w http.ResponseWriter,r *http.Request) {
	data,err:=a.upstream(r.Context(),"/surah"); if err!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
	var items []json.RawMessage; if json.Unmarshal(data,&items)!=nil { fail(w,502,"Invalid Quran data"); return }
	w.Header().Set("Cache-Control","public, max-age=300, stale-while-revalidate=3600"); writeJSON(w,200,map[string]any{"count":len(items),"surahs":json.RawMessage(data)})
}
func (a *app) handleSurah(w http.ResponseWriter,r *http.Request) {
	n,ok:=parseSurah(r.PathValue("number")); if !ok { fail(w,400,"Surah number must be from 1 to 114"); return }
	data,err:=a.upstream(r.Context(),fmt.Sprintf("/surah/%d",n)); if err!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
	w.Header().Set("Cache-Control","public, max-age=300, stale-while-revalidate=3600"); writeJSON(w,200,map[string]any{"surah":json.RawMessage(data)})
}
type ayahData struct { Number int `json:"number"`; NumberInSurah int `json:"numberInSurah"`; Text string `json:"text"`; Juz int `json:"juz"`; Page int `json:"page"`; Audio string `json:"audio"`; Surah struct { Number int `json:"number"` } `json:"surah"` }
type surahData struct { Number int `json:"number"`; Name string `json:"name"`; EnglishName string `json:"englishName"`; NumberOfAyahs int `json:"numberOfAyahs"`; Ayahs []ayahData `json:"ayahs"` }
func (a *app) handleVerses(w http.ResponseWriter,r *http.Request) {
	n,ok:=parseSurah(r.PathValue("number")); if !ok { fail(w,400,"Surah number must be from 1 to 114"); return }
	rec,ok:=reciterFor(r.URL.Query().Get("reciter"),a.defaultReciter); if !ok { fail(w,400,"Unsupported reciter edition"); return }
	raw,err:=a.upstream(r.Context(),fmt.Sprintf("/surah/%d/quran-uthmani",n)); if err!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
	var arabic surahData; if json.Unmarshal(raw,&arabic)!=nil { fail(w,502,"Invalid Quran data"); return }
	audioByNumber:=map[int]string{}
	if rec.Provider=="quran-project" || rec.Provider=="everyayah" {
		for _,ayah:=range arabic.Ayahs { audioByNumber[ayah.NumberInSurah]=audioURL(rec,n,ayah.NumberInSurah) }
	} else {
		audioRaw,e:=a.upstream(r.Context(),fmt.Sprintf("/surah/%d/%s",n,url.PathEscape(audioEdition(rec))))
		if e!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
		var audio surahData; if json.Unmarshal(audioRaw,&audio)!=nil { fail(w,502,"Invalid audio data"); return }
		for _,ayah:=range audio.Ayahs { audioByNumber[ayah.NumberInSurah]=ayah.Audio }
	}
	verses:=make([]map[string]any,0,len(arabic.Ayahs))
	for _,ayah:=range arabic.Ayahs { verses=append(verses,map[string]any{"number":ayah.NumberInSurah,"globalNumber":ayah.Number,"text":ayah.Text,"juz":ayah.Juz,"page":ayah.Page,"audioUrl":audioByNumber[ayah.NumberInSurah]}) }
	w.Header().Set("Cache-Control","public, max-age=300, stale-while-revalidate=3600")
	writeJSON(w,200,map[string]any{"surah":map[string]any{"number":arabic.Number,"name":arabic.Name,"englishName":arabic.EnglishName,"numberOfAyahs":arabic.NumberOfAyahs},"reciter":rec.Edition,"verses":verses})
}
func (a *app) handleReciters(w http.ResponseWriter,r *http.Request) {
	items:=make([]map[string]any,0,len(reciters)); for _,rec:=range reciters { items=append(items,map[string]any{"edition":rec.Edition,"name":rec.Name,"style":rec.Style,"provider":rec.Provider,"imageUrl":nil}) }
	w.Header().Set("Cache-Control","public, max-age=300, stale-while-revalidate=1800")
	writeJSON(w,200,map[string]any{"default":a.defaultReciter,"count":len(items),"reciters":items})
}
func (a *app) handleSurahAudio(w http.ResponseWriter,r *http.Request) {
	n,ok:=parseSurah(r.PathValue("number")); if !ok { fail(w,400,"Surah number must be from 1 to 114"); return }
	rec,ok:=reciterFor(r.URL.Query().Get("reciter"),a.defaultReciter); if !ok { fail(w,400,"Unsupported reciter edition"); return }
	raw,err:=a.upstream(r.Context(),fmt.Sprintf("/surah/%d/quran-uthmani",n)); if err!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
	var arabic surahData; if json.Unmarshal(raw,&arabic)!=nil { fail(w,502,"Invalid Quran data"); return }
	urls:=make([]map[string]any,0,len(arabic.Ayahs))
	if rec.Provider=="quran-project" || rec.Provider=="everyayah" { for _,ayah:=range arabic.Ayahs { urls=append(urls,map[string]any{"ayahNumber":ayah.NumberInSurah,"url":audioURL(rec,n,ayah.NumberInSurah)}) }
	} else {
		audioRaw,e:=a.upstream(r.Context(),fmt.Sprintf("/surah/%d/%s",n,url.PathEscape(audioEdition(rec)))); if e!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
		var audio surahData; if json.Unmarshal(audioRaw,&audio)!=nil { fail(w,502,"Invalid audio data"); return }
		for _,ayah:=range audio.Ayahs { urls=append(urls,map[string]any{"ayahNumber":ayah.NumberInSurah,"url":ayah.Audio}) }
	}
	w.Header().Set("Cache-Control","public, max-age=300, stale-while-revalidate=3600")
	writeJSON(w,200,map[string]any{"surahNumber":n,"reciter":rec.Edition,"audioUrls":urls})
}
func (a *app) handleAyahAudio(w http.ResponseWriter,r *http.Request) {
	n,e:=strconv.Atoi(r.PathValue("number")); if e!=nil || n<1 || n>6236 { fail(w,400,"Ayah number must be from 1 to 6236"); return }
	rec,ok:=reciterFor(r.URL.Query().Get("reciter"),a.defaultReciter); if !ok { fail(w,400,"Unsupported reciter edition"); return }
	if rec.Provider=="quran-project" || rec.Provider=="everyayah" {
		raw,err:=a.upstream(r.Context(),fmt.Sprintf("/ayah/%d/quran-uthmani",n)); if err!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
		var ayah ayahData; if json.Unmarshal(raw,&ayah)!=nil || ayah.Surah.Number<1 { fail(w,502,"Invalid Quran data"); return }
		http.Redirect(w,r,audioURL(rec,ayah.Surah.Number,ayah.NumberInSurah),http.StatusFound); return
	}
	raw,err:=a.upstream(r.Context(),fmt.Sprintf("/ayah/%d/%s",n,url.PathEscape(audioEdition(rec)))); if err!=nil { fail(w,502,"Unable to retrieve Quran data right now"); return }
	var ayah ayahData; if json.Unmarshal(raw,&ayah)!=nil { fail(w,502,"Invalid audio data"); return }
	if ayah.Audio=="" { fail(w,404,"Audio not found"); return }
	http.Redirect(w,r,ayah.Audio,http.StatusFound)
}
func main() {
	port:=os.Getenv("PORT"); if port=="" { port="3000" }
	base:=strings.TrimRight(os.Getenv("ALQURAN_API_BASE"),"/"); if base=="" { base=defaultAPIBase }
	defaultRec:=os.Getenv("DEFAULT_RECITER"); if defaultRec=="" { defaultRec="ar.alafasy" }
	a:=&app{apiBase:base,defaultReciter:defaultRec,cache:newCache(),client:&http.Client{Timeout:envDuration("UPSTREAM_TIMEOUT_MS",12*time.Second)},limiter:newRateLimiter(envInt("API_RATE_LIMIT",120))}
	srv:=&http.Server{Addr:":"+port,Handler:a.handler(),ReadHeaderTimeout:5*time.Second,IdleTimeout:60*time.Second}
	log.Printf("Quraankayga Go API listening on :%s",port)
	if err:=srv.ListenAndServe(); err!=nil && err!=http.ErrServerClosed { log.Fatal(err) }
}
