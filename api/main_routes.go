package main

import (
	"time"

	"github.com/gin-gonic/gin"

	"sean.lane.sh/api/health"
	"sean.lane.sh/api/routes"
	"sean.lane.sh/api/sse"
)

// registerPublicRoutes wires the HTTP surface that run() serves.
// /tables, /allData, and /recentClaims stay unregistered: no frontend consumer.
func registerPublicRoutes(router *gin.Engine, tracker *health.Tracker, refreshEvery time.Duration, sseEnabled bool, sseServer *sse.SseServer) {
	router.GET("/ping", func(c *gin.Context) {
		c.JSON(200, gin.H{
			"message": "pong",
		})
	})
	router.GET("/healthz", health.Handler(tracker, refreshEvery))
	if sseEnabled {
		router.GET("/stream", sse.SseHeadersMiddleware(), sseServer.ServeHTTP(), routes.GetStream)
	}
	router.GET("/territory/:ttype/:id/scores", routes.GetTerritoryScores)
	router.GET("/faction/ranks", routes.GetFactionRanks)
	router.GET("/user/ranks", routes.GetFactionRanks) // compat alias
}
